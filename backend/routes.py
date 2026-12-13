"""FastAPI HTTP routes exposing the Symbolic QA backend capabilities."""

from typing import List, Optional
from fastapi import APIRouter, HTTPException, Query

from .models import (
    EvalCase,
    EvalRunResponse,
    FactTriple,
    HealthResponse,
    KBBuildRequest,
    KBResponse,
    PresetInfo,
    ProductionRule,
    QueryRequest,
    QueryResponse,
)
from .presets import EVAL_CASES, PRESETS
from .state import kb_store

router = APIRouter(prefix="/api", tags=["Symbolic QA"])


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Health check & KB counters",
)
def health_check() -> HealthResponse:
    """Return service readiness along with active Knowledge Base statistics.

    Returns:
        `HealthResponse` describing service status and current fact/rule counts.
    """
    kb = kb_store.get_raw_kb()
    return HealthResponse(
        status="ok",
        service="SYMBOLIC.QA",
        version="1.0.0",
        source_name=kb.source_name,
        facts_count=len(kb.facts),
        rules_count=len(kb.rules),
        entities_count=len(kb.entities),
    )


@router.get(
    "/presets",
    response_model=List[PresetInfo],
    summary="List built-in domain presets",
)
def list_presets() -> List[PresetInfo]:
    """Return all built-in academic and enterprise domain preset documents.

    Returns:
        List of `PresetInfo` records containing keys, labels, and raw text.
    """
    return [
        PresetInfo(key=key, label=data["label"], text=data["text"])
        for key, data in PRESETS.items()
    ]


@router.post(
    "/presets/{preset_key}/load",
    response_model=KBResponse,
    summary="Load a domain preset into the Knowledge Base",
)
def load_preset(preset_key: str) -> KBResponse:
    """Parse and activate a built-in domain preset on the server.

    Args:
        preset_key: Identifier of the preset (e.g., `university`, `solar`).

    Returns:
        Complete `KBResponse` with extracted facts, rules, graph, and suggestions.

    Raises:
        HTTPException: 404 if `preset_key` is unknown.
    """
    if preset_key not in PRESETS:
        raise HTTPException(status_code=404, detail=f"Unknown preset '{preset_key}'.")
    return kb_store.load_preset(preset_key)


@router.get(
    "/kb",
    response_model=KBResponse,
    summary="Get active Knowledge Base state",
)
def get_kb() -> KBResponse:
    """Return the active Knowledge Base facts, rules, graph, and suggestions.

    Returns:
        Serialized `KBResponse` snapshot.
    """
    return kb_store.get_current_kb_response()


@router.get(
    "/kb/facts",
    response_model=List[FactTriple],
    summary="Filter extracted fact triples",
)
def list_facts(
    q: Optional[str] = Query(default=None, description="Case-insensitive filter substring."),
) -> List[FactTriple]:
    """Return extracted fact triples, optionally filtered by ID, subject, predicate, or object.

    Args:
        q: Optional search filter substring.

    Returns:
        Matching list of `FactTriple` entries.
    """
    kb = kb_store.get_raw_kb()
    if not q or not q.strip():
        return kb.facts

    needle = q.strip().lower()
    return [
        fact
        for fact in kb.facts
        if needle in fact.id.lower()
        or needle in fact.subject.lower()
        or needle in fact.predicate.lower()
        or needle in fact.object.lower()
    ]


@router.get(
    "/kb/rules",
    response_model=List[ProductionRule],
    summary="List extracted production rules",
)
def list_rules() -> List[ProductionRule]:
    """Return all Horn-clause IF-THEN production rules in the active KB.

    Returns:
        List of `ProductionRule` objects.
    """
    return kb_store.get_raw_kb().rules


@router.post(
    "/kb/build",
    response_model=KBResponse,
    summary="Parse document text into the Knowledge Base",
)
def build_kb(payload: KBBuildRequest) -> KBResponse:
    """Deterministically parse submitted text or PDF output into the active KB.

    Args:
        payload: `KBBuildRequest` containing document text and optional PDF metadata.

    Returns:
        Updated `KBResponse` containing newly extracted triples, rules, and graph.
    """
    return kb_store.build_kb(
        text=payload.text,
        source_name=payload.source_name,
        page_count=payload.page_count,
        normalize_pdf=payload.normalize_pdf,
    )


@router.post(
    "/query",
    response_model=QueryResponse,
    summary="Run symbolic inference query",
)
def run_query(payload: QueryRequest) -> QueryResponse:
    """Execute deterministic symbolic reasoning for a user query.

    Args:
        payload: `QueryRequest` specifying the question text and reasoning strategy.

    Returns:
        `QueryResponse` with proof verification, answer, citations, trace, and
        highlighted Knowledge Graph node/edge IDs.

    Raises:
        HTTPException: 400 if the query string is blank after trimming.
    """
    cleaned_query = payload.query.strip()
    if not cleaned_query:
        raise HTTPException(status_code=400, detail="Query text must not be empty.")
    return kb_store.query(cleaned_query, strategy=payload.strategy)


@router.get(
    "/evaluate/cases",
    response_model=List[EvalCase],
    summary="List evaluation benchmark test cases",
)
def list_eval_cases() -> List[EvalCase]:
    """Return the 9 ground-truth queries used in the automated evaluation suite.

    Returns:
        List of `EvalCase` records.
    """
    return [EvalCase(**case) for case in EVAL_CASES]


@router.post(
    "/evaluate",
    response_model=EvalRunResponse,
    summary="Run the automated 9-query evaluation suite",
)
def run_evaluation() -> EvalRunResponse:
    """Execute the full benchmark suite against the University Policy preset.

    Returns:
        `EvalRunResponse` with accuracy, precision, recall, F1, latency, and
        per-case verification verdicts.
    """
    return kb_store.run_evaluation()
