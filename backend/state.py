"""Thread-safe Knowledge Base state manager and benchmark runner."""

import threading
from typing import Dict

from .engine import SymbolicInferenceEngine
from .models import (
    CategoryStat,
    EvalCaseResult,
    EvalMetrics,
    EvalRunResponse,
    KBResponse,
    QueryResponse,
)
from .parser import (
    KnowledgeBaseData,
    build_graph_payload,
    generate_suggested_questions,
    parse_document_to_kb,
)
from .presets import EVAL_CASES, PRESETS


class KnowledgeBaseStore:
    """Manages the active Knowledge Base and coordinates inference & benchmarks.

    Uses a re-entrant lock so concurrent FastAPI worker requests read consistent
    Knowledge Base snapshots without race conditions during document rebuilds.
    """

    def __init__(self, default_preset: str = "university") -> None:
        """Initialize the store by loading the default domain preset.

        Args:
            default_preset: Key inside `PRESETS` to parse on startup.
        """
        self._lock = threading.RLock()
        self._engine = SymbolicInferenceEngine()
        preset = PRESETS[default_preset]
        self._kb: KnowledgeBaseData = parse_document_to_kb(
            preset["text"],
            source_name=f"preset:{default_preset}",
            page_count=1,
        )

    def to_response(self, kb: KnowledgeBaseData) -> KBResponse:
        """Serialize a `KnowledgeBaseData` instance into the public API response."""
        return KBResponse(
            source_name=kb.source_name,
            page_count=kb.page_count,
            char_count=kb.char_count,
            parse_time_ms=kb.parse_time_ms,
            raw_text=kb.raw_text,
            facts=kb.facts,
            rules=kb.rules,
            entities=kb.entities,
            adj=kb.adj,
            inDegree=kb.in_degree,
            outDegree=kb.out_degree,
            graph=build_graph_payload(kb),
            suggested_questions=generate_suggested_questions(kb),
        )

    def get_current_kb_response(self) -> KBResponse:
        """Return the serialized snapshot of the currently active Knowledge Base."""
        with self._lock:
            return self.to_response(self._kb)

    def get_raw_kb(self) -> KnowledgeBaseData:
        """Return the active `KnowledgeBaseData` reference under lock protection."""
        with self._lock:
            return self._kb

    def build_kb(
        self,
        text: str,
        source_name: str = "custom",
        page_count: int = 1,
        normalize_pdf: bool = False,
    ) -> KBResponse:
        """Parse arbitrary document text and replace the active Knowledge Base.

        Args:
            text: Raw text or extracted PDF text.
            source_name: Filename or domain identifier.
            page_count: Page count metadata.
            normalize_pdf: Whether to collapse whitespace and segment PDF lines.

        Returns:
            Serialized `KBResponse` for the newly built Knowledge Base.
        """
        parsed = parse_document_to_kb(
            raw_text=text,
            source_name=source_name,
            page_count=page_count,
            normalize_pdf=normalize_pdf,
        )
        with self._lock:
            self._kb = parsed
            return self.to_response(self._kb)

    def load_preset(self, preset_key: str) -> KBResponse:
        """Load and parse a built-in domain preset into the active Knowledge Base.

        Args:
            preset_key: Key identifying an entry in `PRESETS`.

        Returns:
            Serialized `KBResponse` for the loaded preset.

        Raises:
            KeyError: If `preset_key` does not exist in `PRESETS`.
        """
        preset = PRESETS[preset_key]
        return self.build_kb(
            text=preset["text"],
            source_name=f"preset:{preset_key}",
            page_count=1,
            normalize_pdf=False,
        )

    def query(self, query_text: str, strategy: str = "auto") -> QueryResponse:
        """Execute a symbolic inference query against the active Knowledge Base."""
        with self._lock:
            kb_snapshot = self._kb
        return self._engine.execute(kb_snapshot, query_text, strategy=strategy)

    def run_evaluation(self) -> EvalRunResponse:
        """Execute the 9-case benchmark against an isolated `university` KB.

        Evaluating against an isolated preset instance keeps the user's loaded
        workspace Knowledge Base intact while guaranteeing deterministic metrics.

        Returns:
            `EvalRunResponse` containing aggregate KPIs, category pass rates, and
            individual query results.
        """
        bench_kb = parse_document_to_kb(
            PRESETS["university"]["text"],
            source_name="preset:university",
            page_count=1,
        )

        results: list[EvalCaseResult] = []
        cat_counts: Dict[str, Dict[str, int]] = {}
        passed = 0
        tp = 0
        fp = 0
        fn = 0
        total_lat = 0.0

        for tc in EVAL_CASES:
            q_str = str(tc["q"])
            cat = str(tc["cat"])
            exp = str(tc["exp"])
            should_prove = bool(tc["shouldProve"])

            res = self._engine.execute(bench_kb, q_str, strategy="auto")
            total_lat += res.latency_ms

            if should_prove:
                is_pass = res.proven and (exp.lower() in res.answer.lower())
            else:
                is_pass = not res.proven

            if is_pass:
                passed += 1
            if should_prove and is_pass:
                tp += 1
            elif should_prove and not is_pass:
                fn += 1
            elif not should_prove and res.proven:
                fp += 1

            bucket = cat_counts.setdefault(cat, {"pass": 0, "total": 0})
            bucket["total"] += 1
            if is_pass:
                bucket["pass"] += 1

            results.append(
                EvalCaseResult(
                    id=int(tc["id"]),
                    q=q_str,
                    cat=cat,
                    exp=exp,
                    shouldProve=should_prove,
                    actual_answer=res.answer,
                    proven=res.proven,
                    passed=is_pass,
                    latency_ms=res.latency_ms,
                    strategy_used=res.strategy_used,
                    citations=res.citations,
                )
            )

        total_cases = len(EVAL_CASES)
        accuracy = round((passed / total_cases) * 100) if total_cases else 0
        precision = round((tp / (tp + fp)) * 100) if (tp + fp) else 100
        recall = round((tp / (tp + fn)) * 100) if (tp + fn) else 100
        p_dec = precision / 100.0
        r_dec = recall / 100.0
        f1_val = (2 * p_dec * r_dec) / (p_dec + r_dec) if (p_dec + r_dec) else 0.0
        hallucination_rate = round((fp / total_cases) * 100) if total_cases else 0
        avg_latency_ms = round(total_lat / total_cases, 2) if total_cases else 0.0

        categories = [
            CategoryStat(
                category=cat_name,
                passed=stats["pass"],
                total=stats["total"],
                pass_rate=round((stats["pass"] / stats["total"]) * 100),
            )
            for cat_name, stats in cat_counts.items()
        ]

        return EvalRunResponse(
            preset_key="university",
            metrics=EvalMetrics(
                total_cases=total_cases,
                passed_cases=passed,
                accuracy=accuracy,
                precision=precision,
                recall=recall,
                f1_score=f"{f1_val:.2f}",
                hallucination_rate=hallucination_rate,
                avg_latency_ms=avg_latency_ms,
            ),
            categories=categories,
            results=results,
        )


kb_store = KnowledgeBaseStore()
