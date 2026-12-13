"""Deterministic Symbolic Inference Engine (GOFAI).

Supports five formal reasoning mechanisms over the Knowledge Base without any
statistical NLP, embeddings, or generative models:
1. Entity Profile Summary (`Tell me about X` / `What is X?`)
2. Forward Chaining Modus Ponens (`What happens if <condition>?`)
3. Taxonomic Transitive `is_a*` BFS (`Is X a Y?`)
4. Inheritance-Aware Multi-Hop Traversal (`What/Who does X <verb>?`)
5. Boolean Goal Verification (`Does X <verb> Y?`)

Any query without a complete formal proof is rejected under the Closed-World
Assumption (CWA) to enforce 0% hallucination.
"""

from collections import deque
import re
import time
from typing import Dict, List, Optional, Pattern, Set, Tuple

from .models import FactTriple, QueryResponse, TraceStep
from .parser import KnowledgeBaseData, clean_entity

PROFILE_PATTERN: Pattern[str] = re.compile(
    r"^(?:tell\s+me\s+about|what\s+is|describe)\s+(.+)$",
    re.IGNORECASE,
)
FORWARD_PATTERN: Pattern[str] = re.compile(r"^what\s+happens\s+if\s+(.+)$", re.IGNORECASE)
IS_A_PATTERN: Pattern[str] = re.compile(r"^is\s+(.+?)\s+(?:a|an)\s+(.+)$", re.IGNORECASE)
WHAT_DOES_PATTERN: Pattern[str] = re.compile(
    r"^(?:what|who)\s+does\s+(.+?)\s+"
    r"(require|have|orbit|grant|generate|evaluate|report\s+to|belong\s+to|prohibit|accept|lead\s+to|cause)$",
    re.IGNORECASE,
)
DOES_PATTERN: Pattern[str] = re.compile(
    r"^does\s+(.+?)\s+"
    r"(require|have|orbit|grant|offer|generate|prohibit|accept|belong\s+to|report\s+to|lead\s+to)\s+(.+)$",
    re.IGNORECASE,
)

VERB_TO_PREDICATE: Dict[str, str] = {
    "require": "requires",
    "have": "has",
    "orbit": "orbits",
    "grant": "grants",
    "offer": "grants",
    "generate": "grants",
    "evaluate": "grants",
    "report_to": "reports_to",
    "belong_to": "belongs_to",
    "prohibit": "prohibits",
    "accept": "accepts",
    "lead_to": "leads_to",
    "cause": "leads_to",
}

TRANSITIVE_PREDICATES: Set[str] = {"requires", "reports_to", "belongs_to", "leads_to"}
MAX_CHAIN_DEPTH: int = 6


class SymbolicInferenceEngine:
    """Stateless symbolic reasoning engine operating on `KnowledgeBaseData`."""

    @staticmethod
    def resolve_entity(
        kb: KnowledgeBaseData,
        raw: str,
        allow_superstring: bool = False,
    ) -> str:
        """Resolve a user query fragment to a canonical KB entity if present.

        Matches exact case-insensitive equality first (also after stripping a
        leading article like "the"), then checks prefix/substring inclusion
        inside known entities. Superstring matching (`entity in target`) is
        restricted to profile lookups so negative qualifiers (e.g., "Medical
        Course") are never silently truncated under Closed-World verification.

        Args:
            kb: Active Knowledge Base data.
            raw: Raw entity substring parsed from a user question.
            allow_superstring: Whether a longer query phrase may match a contained KB entity.

        Returns:
            Canonical entity string from `kb.entities`, or cleaned `raw` if unknown.
        """
        cleaned = clean_entity(raw)
        cleaned = re.sub(r"^(?:the|a|an)\s+", "", cleaned, flags=re.IGNORECASE).strip()
        target = cleaned.lower()
        if not target:
            return ""

        for entity in kb.entities:
            if entity.lower() == target:
                return entity

        if len(target) >= 2:
            for entity in kb.entities:
                ent_lower = entity.lower()
                if target in ent_lower:
                    return entity
                if allow_superstring and len(ent_lower) >= 3 and ent_lower in target:
                    return entity

        return cleaned

    @staticmethod
    def _fact_lookup_map(kb: KnowledgeBaseData) -> Dict[str, FactTriple]:
        """Build O(1) lookup table mapping fact IDs to `FactTriple` objects."""
        return {fact.id: fact for fact in kb.facts}

    @classmethod
    def bfs_path(
        cls,
        kb: KnowledgeBaseData,
        start: str,
        goal: str,
        allowed_predicates: Set[str],
    ) -> List[FactTriple]:
        """Find shortest directed path from `start` to `goal` over allowed predicates.

        Args:
            kb: Active Knowledge Base data.
            start: Canonical or candidate start entity.
            goal: Target entity name.
            allowed_predicates: Set of edge predicates permitted along the path.

        Returns:
            Ordered list of `FactTriple` edges forming the shortest proof, or `[]`.
        """
        fact_by_id = cls._fact_lookup_map(kb)
        queue: deque[Tuple[str, List[FactTriple]]] = deque([(start, [])])
        visited: Set[str] = {start.lower()}
        goal_lower = goal.lower()

        while queue:
            node, path = queue.popleft()
            for edge in kb.adj.get(node, []):
                if edge.predicate not in allowed_predicates:
                    continue
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue
                next_path = [*path, fact]
                if edge.object.lower() == goal_lower:
                    return next_path
                obj_lower = edge.object.lower()
                if obj_lower not in visited:
                    visited.add(obj_lower)
                    queue.append((edge.object, next_path))

        return []

    @classmethod
    def traverse_with_inheritance(
        cls,
        kb: KnowledgeBaseData,
        start: str,
        target_pred: str,
    ) -> Tuple[List[str], List[FactTriple], int, bool]:
        """Collect all objects reachable via `target_pred` and `is_a` inheritance.

        Traverses `is_a` edges upward to inherit superclass properties and also
        follows transitive relation chains (e.g., `requires`, `reports_to`). Only
        records `is_a` edges that belong to a successful proof branch.

        Args:
            kb: Active Knowledge Base data.
            start: Starting entity name.
            target_pred: Target relation predicate (e.g., `"requires"`).

        Returns:
            Tuple of `(targets, proof_facts, max_depth, used_inheritance)`.
        """
        fact_by_id = cls._fact_lookup_map(kb)
        targets: List[str] = []
        seen_targets: Set[str] = set()
        proof_facts: List[FactTriple] = []
        seen_fact_ids: Set[str] = set()
        visited: Set[str] = {start.lower()}
        max_depth = 0
        used_inheritance = False

        # Queue entries: (current_node, hop_depth, pending_is_a_facts, inherited_flag)
        queue: deque[Tuple[str, int, List[FactTriple], bool]] = deque(
            [(start, 0, [], False)]
        )

        def record_fact(fact: FactTriple) -> None:
            if fact.id not in seen_fact_ids:
                seen_fact_ids.add(fact.id)
                proof_facts.append(fact)

        while queue:
            node, depth, pending_inh, inh_flag = queue.popleft()
            for edge in kb.adj.get(node, []):
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue

                if edge.predicate == target_pred:
                    for inh_fact in pending_inh:
                        record_fact(inh_fact)
                    if inh_flag:
                        used_inheritance = True

                    if edge.object not in seen_targets:
                        seen_targets.add(edge.object)
                        targets.append(edge.object)
                        record_fact(fact)
                        max_depth = max(max_depth, depth + 1)

                    obj_lower = edge.object.lower()
                    if target_pred in TRANSITIVE_PREDICATES and obj_lower not in visited:
                        visited.add(obj_lower)
                        queue.append((edge.object, depth + 1, [], inh_flag))

                elif edge.predicate == "is_a":
                    obj_lower = edge.object.lower()
                    if obj_lower not in visited:
                        visited.add(obj_lower)
                        queue.append(
                            (edge.object, depth + 1, [*pending_inh, fact], True)
                        )

        return targets, proof_facts, max_depth, used_inheritance

    def execute(self, kb: KnowledgeBaseData, query_text: str, strategy: str = "auto") -> QueryResponse:
        """Execute a deterministic symbolic query against the Knowledge Base.

        Args:
            kb: Active Knowledge Base data.
            query_text: Question string submitted by the user or benchmark.
            strategy: `"auto"`, `"forward"`, `"bfs"`, or `"profile"`.

        Returns:
            `QueryResponse` containing verification status, answer, citations, trace,
            and graph highlight IDs.
        """
        t0 = time.perf_counter()
        normalized_q = query_text.strip().rstrip("?").strip()
        trace: List[TraceStep] = [
            TraceStep(
                tag="PARSE",
                msg=f'Decomposing query "{query_text}" [Mode: {strategy.upper()}]',
            )
        ]

        if strategy == "profile":
            prof_match = PROFILE_PATTERN.match(normalized_q)
            target_raw = prof_match.group(1) if prof_match else normalized_q
            res = self._try_profile(kb, target_raw, t0, trace)
            if res:
                return res
            return self._cwa_rejection(query_text, t0, trace)

        if strategy == "forward":
            if_match = FORWARD_PATTERN.match(normalized_q)
            cond_raw = if_match.group(1) if if_match else normalized_q
            res = self._try_forward_chaining(kb, cond_raw, t0, trace)
            if res:
                return res
            return self._cwa_rejection(query_text, t0, trace)

        if strategy == "bfs":
            for handler in (
                self._dispatch_is_a,
                self._dispatch_what_does,
                self._dispatch_does,
            ):
                res = handler(kb, normalized_q, t0, trace)
                if res:
                    return res
            return self._cwa_rejection(query_text, t0, trace)

        # Auto strategy: Profile -> Forward Chaining -> is_a BFS -> Inheritance BFS -> Boolean Check
        prof_match = PROFILE_PATTERN.match(normalized_q)
        if prof_match:
            res = self._try_profile(kb, prof_match.group(1), t0, trace)
            if res:
                return res

        if_match = FORWARD_PATTERN.match(normalized_q)
        if if_match:
            res = self._try_forward_chaining(kb, if_match.group(1), t0, trace)
            if res:
                return res

        for handler in (
            self._dispatch_is_a,
            self._dispatch_what_does,
            self._dispatch_does,
        ):
            res = handler(kb, normalized_q, t0, trace)
            if res:
                return res

        return self._cwa_rejection(query_text, t0, trace)

    def _try_profile(
        self,
        kb: KnowledgeBaseData,
        target_raw: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Collect all incoming and outgoing facts directly referencing an entity."""
        ent = self.resolve_entity(kb, target_raw, allow_superstring=True)
        trace.append(TraceStep(tag="GROUND", msg=f'Resolved entity profile target: "{ent}"'))

        ent_lower = ent.lower()
        out_facts = [f for f in kb.facts if f.subject.lower() == ent_lower]
        in_facts = [f for f in kb.facts if f.object.lower() == ent_lower]
        all_facts = [*out_facts, *in_facts]

        if not all_facts:
            return None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(all_facts, trace)
        if out_facts:
            summary = "; ".join(
                f"{f.predicate.replace('_', ' ')} {f.object}" for f in out_facts
            )
        else:
            referrers = ", ".join(f.subject for f in in_facts)
            summary = f"Referenced by {referrers}"

        return QueryResponse(
            proven=True,
            answer=f"{ent}: {summary}.",
            strategy_used="Entity Profile Summary",
            citations=citations,
            depth=1,
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _try_forward_chaining(
        self,
        kb: KnowledgeBaseData,
        cond_raw: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Apply iterative Modus Ponens rule firing up to fixpoint or `MAX_CHAIN_DEPTH`."""
        init_cond = clean_entity(cond_raw)
        trace.append(
            TraceStep(tag="GOAL", msg=f'Forward Chaining from antecedent: "{init_cond}"')
        )

        working_memory: List[str] = [init_cond]
        derived: List[str] = []
        fired_rules: Set[str] = set()
        citations: List[str] = []
        depth = 0
        changed = True

        while changed and depth < MAX_CHAIN_DEPTH:
            changed = False
            for rule in kb.rules:
                if rule.id in fired_rules:
                    continue
                r_cond_lower = rule.condition.lower()
                matched = any(
                    mem.lower() == r_cond_lower
                    or mem.lower() in r_cond_lower
                    or r_cond_lower in mem.lower()
                    for mem in working_memory
                )
                if matched:
                    fired_rules.add(rule.id)
                    working_memory.append(rule.conclusion)
                    derived.append(rule.conclusion)
                    citations.append(rule.id)
                    depth += 1
                    changed = True
                    trace.append(
                        TraceStep(
                            tag=rule.id,
                            msg=f'MODUS PONENS: "{rule.condition}" ⊢ "{rule.conclusion}"',
                        )
                    )

        if not derived:
            return None

        joined = " → consequently, ".join(derived)
        return QueryResponse(
            proven=True,
            answer=f"If {init_cond}, then {joined}.",
            strategy_used="Forward Chaining (Modus Ponens)",
            citations=citations,
            depth=depth,
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=[],
            lit_edges=[],
        )

    def _dispatch_is_a(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Handle `Is X a/an Y?` taxonomic reachability queries."""
        match = IS_A_PATTERN.match(normalized_q)
        if not match:
            return None

        subj = self.resolve_entity(kb, match.group(1))
        obj = self.resolve_entity(kb, match.group(2))
        trace.append(TraceStep(tag="BFS", msg=f"Searching is_a* path: ({subj}) → ({obj})"))

        path = self.bfs_path(kb, subj, obj, {"is_a"})
        if not path:
            return None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(path, trace)
        hop_note = f" (inferred transitively across {len(path)} hops)" if len(path) > 1 else ""
        return QueryResponse(
            proven=True,
            answer=f"Yes, {subj} is a {obj}{hop_note}.",
            strategy_used="Multi-Hop BFS Search" if len(path) > 1 else "Direct Fact Lookup",
            citations=citations,
            depth=len(path),
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _dispatch_what_does(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Handle `What/Who does X <verb>?` queries with `is_a` inheritance."""
        match = WHAT_DOES_PATTERN.match(normalized_q)
        if not match:
            return None

        subj = self.resolve_entity(kb, match.group(1))
        verb_key = re.sub(r"\s+", "_", match.group(2).lower())
        pred = VERB_TO_PREDICATE.get(verb_key, verb_key)
        trace.append(
            TraceStep(
                tag="INFER",
                msg=f"Traversing ({subj}, {pred}*, ?X) with is_a inheritance",
            )
        )

        targets, facts, max_depth, used_inh = self.traverse_with_inheritance(kb, subj, pred)
        if not targets:
            return None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(facts, trace)
        if used_inh:
            strategy_used = "Taxonomic Inheritance + BFS"
        elif max_depth > 1:
            strategy_used = "Multi-Hop BFS Search"
        else:
            strategy_used = "Direct Fact Lookup"

        return QueryResponse(
            proven=True,
            answer=f"{subj} {pred.replace('_', ' ')}: {', '.join(targets)}.",
            strategy_used=strategy_used,
            citations=citations,
            depth=max_depth,
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _dispatch_does(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Handle boolean verification queries (`Does X <verb> Y?`)."""
        match = DOES_PATTERN.match(normalized_q)
        if not match:
            return None

        subj = self.resolve_entity(kb, match.group(1))
        verb_key = re.sub(r"\s+", "_", match.group(2).lower())
        pred = VERB_TO_PREDICATE.get(verb_key, verb_key)
        obj = self.resolve_entity(kb, match.group(3))
        trace.append(
            TraceStep(tag="VERIFY", msg=f"Checking boolean goal: ({subj}, {pred}*, {obj})")
        )

        targets, facts, max_depth, _ = self.traverse_with_inheritance(kb, subj, pred)
        if not any(target.lower() == obj.lower() for target in targets):
            return None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(facts, trace)
        return QueryResponse(
            proven=True,
            answer=f"Yes, {subj} {pred.replace('_', ' ')} {obj}.",
            strategy_used="Multi-Hop Verification" if max_depth > 1 else "Direct Fact Lookup",
            citations=citations,
            depth=max_depth,
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    @staticmethod
    def _collect_proof_artifacts(
        facts: List[FactTriple],
        trace: List[TraceStep],
    ) -> Tuple[List[str], List[str], List[str]]:
        """Populate proof trace lines, unique citations, and highlighted graph IDs."""
        citations: List[str] = []
        lit_nodes: List[str] = []
        lit_edges: List[str] = []
        seen_cites: Set[str] = set()
        seen_nodes: Set[str] = set()

        for fact in facts:
            if fact.id not in seen_cites:
                seen_cites.add(fact.id)
                citations.append(fact.id)
                lit_edges.append(fact.id)
            for node in (fact.subject, fact.object):
                if node not in seen_nodes:
                    seen_nodes.add(node)
                    lit_nodes.append(node)
            trace.append(
                TraceStep(
                    tag=fact.id,
                    msg=f"({fact.subject}) —[{fact.predicate}]→ ({fact.object})",
                )
            )

        return citations, lit_nodes, lit_edges

    @classmethod
    def _cwa_rejection(
        cls,
        query_text: str,
        t0: float,
        trace: List[TraceStep],
    ) -> QueryResponse:
        """Return a formal Closed-World Assumption rejection when no proof exists."""
        trace.append(
            TraceStep(
                tag="CWA",
                msg="No fact, inheritance chain, or rule proves this query. Rejecting.",
            )
        )
        return QueryResponse(
            proven=False,
            answer=(
                "Insufficient Knowledge / Cannot Be Derived: Under the Closed-World "
                f'Assumption, the Knowledge Base contains no verified proof for "{query_text}".'
            ),
            strategy_used="Closed-World Assumption (CWA)",
            citations=[],
            depth=0,
            latency_ms=cls._elapsed_ms(t0),
            trace=trace,
            lit_nodes=[],
            lit_edges=[],
        )

    @staticmethod
    def _elapsed_ms(t0: float) -> float:
        """Compute elapsed execution time in milliseconds rounded to 2 decimals."""
        return round((time.perf_counter() - t0) * 1000.0, 2)
