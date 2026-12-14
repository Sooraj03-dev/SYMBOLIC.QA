"""Deterministic Symbolic Inference Engine (GOFAI).

Supports formal reasoning and deterministic search over the Knowledge Base
without any statistical NLP, embeddings, or generative models:
1. Entity Profile Summary (`Tell me about X` / `What is X?`)
2. Forward Chaining Modus Ponens (`What happens if <condition>?`) with disjunctive
   antecedents and `is_a` taxonomic grounding
3. Taxonomic Transitive `is_a*` BFS (`Is X a Y?`)
4. Inheritance-Aware Multi-Hop Traversal (`What/Who does X <verb>?`)
5. Minimal-Proof Boolean Goal Verification (`Does X <verb> Y?`)
6. Reverse Subject & Subclass Search (`What orbits Sun?`, `Who reports to CTO?`)
7. Shortest-Path Connection Search (`How is X connected to Y?`)
8. Multi-Term Symbolic KB Search Fallback (bare keywords / field qualifiers)

Any query without a complete formal proof is rejected under the Closed-World
Assumption (CWA) to enforce 0% hallucination.
"""

from collections import deque
import re
import time
from typing import Dict, List, Optional, Pattern, Set, Tuple

from .models import AdjacencyEdge, FactTriple, QueryResponse, TraceStep
from .parser import KnowledgeBaseData, clean_entity
from .search import parse_search_query, search_entities, search_facts, search_rules

PROFILE_PATTERN: Pattern[str] = re.compile(
    r"^(?:tell\s+me\s+about|what\s+is|what\s+are|who\s+is|who\s+are|"
    r"describe|profile|lookup|search\s+for)\s+(.+)$",
    re.IGNORECASE,
)
FORWARD_PATTERN: Pattern[str] = re.compile(
    r"^(?:what\s+happens\s+if|what\s+if|if|suppose|assuming)\s+(.+)$",
    re.IGNORECASE,
)
CONNECTION_PATTERN: Pattern[str] = re.compile(
    r"^(?:"
    r"how\s+(?:is|are)\s+(.+?)\s+(?:connected|related|linked)\s+to\s+(.+)"
    r"|(?:what\s+is\s+the\s+)?(?:path|connection|link|relation)\s+(?:between|from)\s+(.+?)\s+(?:and|to)\s+(.+)"
    r"|is\s+(.+?)\s+(?:connected|related|linked)\s+to\s+(.+)"
    r")$",
    re.IGNORECASE,
)
IS_A_PATTERN: Pattern[str] = re.compile(
    r"^(?:is|are)\s+(.+?)\s+(?:a|an)\s+(.+)$",
    re.IGNORECASE,
)
IS_A_INSTANCES_PATTERN: Pattern[str] = re.compile(
    r"^(?:"
    r"(?:list|show|find)\s+(?:all\s+(?:instances\s+of\s+)?|instances\s+of\s+)(.+)"
    r"|which\s+(?:\w+\s+)?(?:is\s+a|is\s+an|are)\s+(.+)"
    r"|(?:what|who)\s+are\s+(?:all\s+)?(?:the\s+)?(?:instances|subclasses|types|kinds)\s+of\s+(.+)"
    r")$",
    re.IGNORECASE,
)
WHAT_DOES_PATTERN: Pattern[str] = re.compile(
    r"^(?:what|who)\s+(?:does|do)\s+(.+?)\s+"
    r"(require|need|must\s+have|have|include|contain|orbit|grant|offer|generate|evaluate|"
    r"report\s+to|belong\s+to|part\s+of|located\s+in|prohibit|forbid|accept|lead\s+to|cause|result\s+in|"
    r"approve|manage|teach|lead)$",
    re.IGNORECASE,
)
PASSIVE_FORWARD_PATTERN: Pattern[str] = re.compile(
    r"^(?:who|what)\s+(?:is|are)\s+(.+?)\s+(?:managed|taught|led|approved)\s+by$",
    re.IGNORECASE,
)
PASSIVE_REVERSE_PATTERN: Pattern[str] = re.compile(
    r"^(?:what|who|which(?:\s+\w+)?)\s+(?:is|are)\s+(?:managed|taught|led|approved)\s+by\s+(.+)$",
    re.IGNORECASE,
)
DOES_PATTERN: Pattern[str] = re.compile(
    r"^(?:does|do)\s+(.+?)\s+"
    r"(require|need|have|include|contain|orbit|grant|offer|generate|evaluate|"
    r"prohibit|forbid|accept|belong\s+to|report\s+to|lead\s+to|cause|result\s+in)\s+(.+)$",
    re.IGNORECASE,
)
PASSIVE_DOES_PATTERN: Pattern[str] = re.compile(
    r"^(?:is|are)\s+(.+?)\s+(?:managed|taught|led|approved)\s+by\s+(.+)$",
    re.IGNORECASE,
)
REVERSE_WHAT_PATTERN: Pattern[str] = re.compile(
    r"^(?:what|who|which(?:\s+\w+)?)\s+"
    r"(requires?|needs?|has|have|includes?|contains?|orbits?|grants?|offers?|generates?|evaluates?|"
    r"reports?\s+to|belongs?\s+to|prohibits?|forbids?|accepts?|leads?\s+to|causes?|results?\s+in|"
    r"approved|managed|taught|led)\s+(.+)$",
    re.IGNORECASE,
)

VERB_TO_PREDICATE: Dict[str, str] = {
    "require": "requires",
    "requires": "requires",
    "need": "requires",
    "needs": "requires",
    "must_have": "requires",
    "have": "has",
    "has": "has",
    "include": "has",
    "includes": "has",
    "contain": "has",
    "contains": "has",
    "orbit": "orbits",
    "orbits": "orbits",
    "grant": "grants",
    "grants": "grants",
    "offer": "grants",
    "offers": "grants",
    "generate": "grants",
    "generates": "grants",
    "evaluate": "grants",
    "evaluates": "grants",
    "report_to": "reports_to",
    "reports_to": "reports_to",
    "belong_to": "belongs_to",
    "belongs_to": "belongs_to",
    "part_of": "belongs_to",
    "located_in": "belongs_to",
    "prohibit": "prohibits",
    "prohibits": "prohibits",
    "forbid": "prohibits",
    "forbids": "prohibits",
    "accept": "accepts",
    "accepts": "accepts",
    "lead_to": "leads_to",
    "leads_to": "leads_to",
    "cause": "leads_to",
    "causes": "leads_to",
    "result_in": "leads_to",
    "results_in": "leads_to",
    "approve": "approved_by",
    "approved": "approved_by",
    "manage": "approved_by",
    "managed": "approved_by",
    "teach": "approved_by",
    "taught": "approved_by",
    "lead": "approved_by",
    "led": "approved_by",
}

ALL_PREDICATES: Set[str] = {
    "is_a",
    "requires",
    "has",
    "leads_to",
    "orbits",
    "belongs_to",
    "reports_to",
    "approved_by",
    "prohibits",
    "accepts",
    "grants",
    "has_value",
}

TRANSITIVE_PREDICATES: Set[str] = {"requires", "reports_to", "belongs_to", "leads_to"}
MAX_CHAIN_DEPTH: int = 6


def _compact_alnum(value: str) -> str:
    """Strip non-alphanumeric characters and lowercase for punctuation-tolerant match."""
    return re.sub(r"[^a-z0-9]", "", value.lower())


def _singularize_token(word: str) -> str:
    """Deterministically strip simple English plural suffix for exact entity lookup."""
    if len(word) >= 5 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) >= 5 and word.endswith("es") and not word.endswith(("ses", "xes", "zes")):
        return word[:-1]
    if len(word) >= 4 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def _normalize_rule_operators(text: str) -> str:
    """Normalize mathematical comparison symbols into canonical text phrases."""
    normalized = text.lower()
    replacements = [
        (r"<=", " at most "),
        (r">=", " at least "),
        (r"<", " below "),
        (r">", " above "),
    ]
    for sym, word in replacements:
        normalized = re.sub(sym, word, normalized)
    return re.sub(r"\s+", " ", normalized).strip()


def _expand_rule_disjuncts(condition: str) -> List[str]:
    """Expand simple `A or B` disjunctive rule antecedents into candidate conditions."""
    cond_norm = _normalize_rule_operators(condition)
    variants = [cond_norm]
    if " or " in cond_norm:
        parts = [p.strip() for p in re.split(r"\s+or\s+", cond_norm) if p.strip()]
        if len(parts) >= 2:
            head_tokens = parts[0].split()
            for idx, part in enumerate(parts):
                variants.append(part)
                if idx > 0 and len(part.split()) == 1 and len(head_tokens) >= 2:
                    variants.append(f"{' '.join(head_tokens[:-1])} {part}")
    return list(dict.fromkeys(variants))


class SymbolicInferenceEngine:
    """Stateless symbolic reasoning engine operating on `KnowledgeBaseData`."""

    @staticmethod
    def resolve_entity(
        kb: KnowledgeBaseData,
        raw: str,
        allow_superstring: bool = False,
    ) -> str:
        """Resolve a user query fragment to a canonical KB entity using ranked matching.

        Matching precedence:
        1. Exact case-insensitive equality (after stripping leading `the/a/an`).
        2. Punctuation-normalized compact equality (e.g., `BTech CSE` -> `B.Tech CSE`).
        3. Singularized exact equality (e.g., `Planets` -> `Planet`).
        4. Relevance-scored substring / token-subset inclusion inside KB entities
           (prefix > word-boundary > contiguous substring > tighter length).
           Requires ALL query tokens to appear in the candidate entity so unknown
           qualifiers (e.g., `Medical Course`) never collapse onto `Course`.
        5. Superstring inclusion (`entity in target`), restricted to profile lookups.
        """
        cleaned = clean_entity(raw)
        cleaned = re.sub(r"^(?:the|a|an)\s+", "", cleaned, flags=re.IGNORECASE).strip()
        target = cleaned.lower()
        if not target:
            return ""

        for entity in kb.entities:
            if entity.lower() == target:
                return entity

        target_compact = _compact_alnum(target)
        if len(target_compact) >= 3:
            for entity in kb.entities:
                if _compact_alnum(entity) == target_compact:
                    return entity

        target_words = target.split()
        if target_words:
            singular_target = " ".join([*target_words[:-1], _singularize_token(target_words[-1])])
            if singular_target != target:
                for entity in kb.entities:
                    if entity.lower() == singular_target:
                        return entity

        if len(target) >= 2:
            target_tokens = [tok for tok in re.split(r"[\s/,_-]+", target) if tok]
            candidates: List[Tuple[int, int, int, int, int, str]] = []
            for idx, entity in enumerate(kb.entities):
                ent_lower = entity.lower()
                is_substr = target in ent_lower
                is_token_subset = bool(target_tokens) and all(
                    tok in ent_lower or _singularize_token(tok) in ent_lower
                    for tok in target_tokens
                )
                if not is_substr and not is_token_subset:
                    continue

                is_prefix = 0 if ent_lower.startswith(target) else 1
                is_word_boundary = (
                    0
                    if re.search(rf"(?<!\w){re.escape(target)}(?!\w)", ent_lower)
                    else 1
                )
                substr_rank = 0 if is_substr else 1
                len_diff = abs(len(ent_lower) - len(target))
                candidates.append(
                    (substr_rank, is_prefix, is_word_boundary, len_diff, idx, entity)
                )

            if candidates:
                candidates.sort(key=lambda item: item[:5])
                return candidates[0][5]

            if allow_superstring:
                super_candidates: List[Tuple[int, int, int, str]] = []
                for idx, entity in enumerate(kb.entities):
                    ent_lower = entity.lower()
                    if len(ent_lower) >= 3 and ent_lower in target:
                        wb = (
                            0
                            if re.search(rf"(?<!\w){re.escape(ent_lower)}(?!\w)", target)
                            else 1
                        )
                        super_candidates.append((wb, -len(ent_lower), idx, entity))
                if super_candidates:
                    super_candidates.sort(key=lambda item: item[:3])
                    return super_candidates[0][3]

        return cleaned

    @staticmethod
    def _entity_exists(kb: KnowledgeBaseData, name: str) -> bool:
        """Check whether `name` is a canonical entity in `kb.entities`."""
        low = name.lower()
        return any(entity.lower() == low for entity in kb.entities)

    @staticmethod
    def _adj_for(
        adj_map: Dict[str, List[AdjacencyEdge]],
        node: str,
    ) -> List[AdjacencyEdge]:
        """Lookup adjacency edges by exact or case-insensitive entity name."""
        if node in adj_map:
            return adj_map[node]
        low = node.lower()
        for key, edges in adj_map.items():
            if key.lower() == low:
                return edges
        return []

    @staticmethod
    def _rev_adj_for(kb: KnowledgeBaseData, node: str) -> List[AdjacencyEdge]:
        """Lookup incoming reverse edges for `node` (falling back if `rev_adj` empty)."""
        if kb.rev_adj:
            return SymbolicInferenceEngine._adj_for(kb.rev_adj, node)
        low = node.lower()
        return [
            AdjacencyEdge(predicate=f.predicate, object=f.subject, factId=f.id)
            for f in kb.facts
            if f.object.lower() == low
        ]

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
        """Find shortest directed path from `start` to `goal` over allowed predicates."""
        fact_by_id = cls._fact_lookup_map(kb)
        queue: deque[Tuple[str, List[FactTriple]]] = deque([(start, [])])
        visited: Set[str] = {start.lower()}
        goal_lower = goal.lower()

        while queue:
            node, path = queue.popleft()
            for edge in cls._adj_for(kb.adj, node):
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
    def bfs_path_with_inheritance(
        cls,
        kb: KnowledgeBaseData,
        start: str,
        goal: str,
        target_pred: str,
    ) -> List[FactTriple]:
        """Find the shortest formal proof path for `(start, target_pred*, goal)` with `is_a`."""
        fact_by_id = cls._fact_lookup_map(kb)
        goal_lower = goal.lower()
        is_transitive = target_pred in TRANSITIVE_PREDICATES
        # Queue: (node, has_taken_target_pred, path)
        queue: deque[Tuple[str, bool, List[FactTriple]]] = deque([(start, False, [])])
        visited: Set[Tuple[str, bool]] = {(start.lower(), False)}

        while queue:
            node, taken_target, path = queue.popleft()
            for edge in cls._adj_for(kb.adj, node):
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue

                if edge.predicate == target_pred:
                    if taken_target and not is_transitive:
                        continue
                    next_path = [*path, fact]
                    if edge.object.lower() == goal_lower:
                        return next_path
                    state = (edge.object.lower(), True)
                    if state not in visited:
                        visited.add(state)
                        queue.append((edge.object, True, next_path))

                elif edge.predicate == "is_a":
                    state = (edge.object.lower(), taken_target)
                    if state not in visited:
                        visited.add(state)
                        queue.append((edge.object, taken_target, [*path, fact]))

        return []

    @classmethod
    def bfs_undirected_path(
        cls,
        kb: KnowledgeBaseData,
        start: str,
        goal: str,
    ) -> List[Tuple[FactTriple, str]]:
        """Find shortest undirected path between `start` and `goal` across all edges."""
        fact_by_id = cls._fact_lookup_map(kb)
        goal_lower = goal.lower()
        queue: deque[Tuple[str, List[Tuple[FactTriple, str]]]] = deque([(start, [])])
        visited: Set[str] = {start.lower()}

        while queue:
            node, path = queue.popleft()
            neighbors: List[Tuple[AdjacencyEdge, str]] = [
                (edge, "forward") for edge in cls._adj_for(kb.adj, node)
            ] + [
                (edge, "reverse") for edge in cls._rev_adj_for(kb, node)
            ]
            for edge, direction in neighbors:
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue
                next_path = [*path, (fact, direction)]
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
        """Collect all objects reachable via `target_pred` and `is_a` inheritance."""
        fact_by_id = cls._fact_lookup_map(kb)
        targets: List[str] = []
        seen_targets: Set[str] = set()
        proof_facts: List[FactTriple] = []
        seen_fact_ids: Set[str] = set()
        visited: Set[str] = {start.lower()}
        max_depth = 0
        used_inheritance = False

        queue: deque[Tuple[str, int, List[FactTriple], bool]] = deque(
            [(start, 0, [], False)]
        )

        def record_fact(fact: FactTriple) -> None:
            if fact.id not in seen_fact_ids:
                seen_fact_ids.add(fact.id)
                proof_facts.append(fact)

        while queue:
            node, depth, pending_inh, inh_flag = queue.popleft()
            for edge in cls._adj_for(kb.adj, node):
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

    @classmethod
    def traverse_reverse_with_inheritance(
        cls,
        kb: KnowledgeBaseData,
        target_obj: str,
        target_pred: str,
    ) -> Tuple[List[str], List[str], List[FactTriple], int]:
        """Collect all subjects pointing to `target_obj` via `target_pred` and subclasses."""
        fact_by_id = cls._fact_lookup_map(kb)
        direct_subjects: List[str] = []
        inherited_subjects: List[str] = []
        seen_direct: Set[str] = set()
        seen_inherited: Set[str] = set()
        proof_facts: List[FactTriple] = []
        seen_fact_ids: Set[str] = set()
        max_depth = 0

        def record_fact(fact: FactTriple) -> None:
            if fact.id not in seen_fact_ids:
                seen_fact_ids.add(fact.id)
                proof_facts.append(fact)

        # Phase 1: Reverse traversal along target_pred
        pred_visited: Set[str] = {target_obj.lower()}
        pred_queue: deque[Tuple[str, int]] = deque([(target_obj, 0)])
        is_transitive = target_pred in TRANSITIVE_PREDICATES or target_pred == "is_a"

        while pred_queue:
            node, depth = pred_queue.popleft()
            for edge in cls._rev_adj_for(kb, node):
                if edge.predicate != target_pred:
                    continue
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue
                record_fact(fact)
                subj_lower = edge.object.lower()
                if subj_lower not in seen_direct:
                    seen_direct.add(subj_lower)
                    direct_subjects.append(edge.object)
                    max_depth = max(max_depth, depth + 1)
                if is_transitive and subj_lower not in pred_visited:
                    pred_visited.add(subj_lower)
                    pred_queue.append((edge.object, depth + 1))

        if not direct_subjects or target_pred == "is_a":
            return direct_subjects, inherited_subjects, proof_facts, max_depth

        # Phase 2: Reverse `is_a*` from discovered subjects to find inheriting subclasses
        inh_visited: Set[str] = {s.lower() for s in direct_subjects}
        inh_queue: deque[Tuple[str, int]] = deque([(s, 1) for s in direct_subjects])

        while inh_queue:
            node, depth = inh_queue.popleft()
            for edge in cls._rev_adj_for(kb, node):
                if edge.predicate != "is_a":
                    continue
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue
                record_fact(fact)
                child_lower = edge.object.lower()
                if child_lower not in seen_direct and child_lower not in seen_inherited:
                    seen_inherited.add(child_lower)
                    inherited_subjects.append(edge.object)
                    max_depth = max(max_depth, depth + 1)
                if child_lower not in inh_visited:
                    inh_visited.add(child_lower)
                    inh_queue.append((edge.object, depth + 1))

        return direct_subjects, inherited_subjects, proof_facts, max_depth

    @classmethod
    def _collect_ancestors_with_facts(
        cls,
        kb: KnowledgeBaseData,
        start: str,
    ) -> List[Tuple[str, List[FactTriple]]]:
        """Return all `is_a*` ancestors of `start` along with shortest proof paths."""
        fact_by_id = cls._fact_lookup_map(kb)
        queue: deque[Tuple[str, List[FactTriple]]] = deque([(start, [])])
        visited: Set[str] = {start.lower()}
        ancestors: List[Tuple[str, List[FactTriple]]] = []

        while queue:
            node, path = queue.popleft()
            for edge in cls._adj_for(kb.adj, node):
                if edge.predicate != "is_a":
                    continue
                fact = fact_by_id.get(edge.factId)
                if not fact:
                    continue
                obj_lower = edge.object.lower()
                if obj_lower not in visited:
                    visited.add(obj_lower)
                    next_path = [*path, fact]
                    ancestors.append((edge.object, next_path))
                    queue.append((edge.object, next_path))
        return ancestors

    def execute(self, kb: KnowledgeBaseData, query_text: str, strategy: str = "auto") -> QueryResponse:
        """Execute a deterministic symbolic query against the Knowledge Base."""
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
            return res if res else self._cwa_rejection(query_text, t0, trace)

        if strategy == "forward":
            if_match = FORWARD_PATTERN.match(normalized_q)
            cond_raw = if_match.group(1) if if_match else normalized_q
            res = self._try_forward_chaining(kb, cond_raw, t0, trace)
            return res if res else self._cwa_rejection(query_text, t0, trace)

        if strategy == "bfs":
            for handler in (
                self._dispatch_connection,
                self._dispatch_is_a,
                self._dispatch_is_a_instances,
                self._dispatch_what_does,
                self._dispatch_passive_forward,
                self._dispatch_does,
                self._dispatch_passive_does,
                self._dispatch_reverse_what,
                self._dispatch_passive_reverse,
            ):
                matched, res = handler(kb, normalized_q, t0, trace)
                if matched:
                    return res if res else self._cwa_rejection(query_text, t0, trace)
            return self._cwa_rejection(query_text, t0, trace)

        # Auto strategy: Connection -> Forward Chaining -> Passive/Reverse/Profile -> BFS -> Search Fallback
        conn_matched, conn_res = self._dispatch_connection(kb, normalized_q, t0, trace)
        if conn_matched:
            return conn_res if conn_res else self._cwa_rejection(query_text, t0, trace)

        if_match = FORWARD_PATTERN.match(normalized_q)
        if if_match:
            res = self._try_forward_chaining(kb, if_match.group(1), t0, trace)
            return res if res else self._cwa_rejection(query_text, t0, trace)

        for handler in (
            self._dispatch_is_a_instances,
            self._dispatch_passive_reverse,
            self._dispatch_passive_forward,
            self._dispatch_passive_does,
            self._dispatch_is_a,
            self._dispatch_what_does,
            self._dispatch_does,
            self._dispatch_reverse_what,
        ):
            matched, res = handler(kb, normalized_q, t0, trace)
            if matched:
                return res if res else self._cwa_rejection(query_text, t0, trace)

        prof_match = PROFILE_PATTERN.match(normalized_q)
        if prof_match:
            res = self._try_profile(kb, prof_match.group(1), t0, trace)
            return res if res else self._cwa_rejection(query_text, t0, trace)

        # Bare keyword / entity / field-qualified search fallback when no question template matched
        search_res = self._try_keyword_search(kb, normalized_q, t0, trace)
        if search_res:
            return search_res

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
        """Apply iterative Modus Ponens rule firing with disjuncts and `is_a` grounding."""
        init_cond = clean_entity(cond_raw)
        trace.append(
            TraceStep(tag="GOAL", msg=f'Forward Chaining from antecedent: "{init_cond}"')
        )

        # Build working memory items as (condition_text, supporting_facts)
        working_memory: List[Tuple[str, List[FactTriple]]] = [(init_cond, [])]

        # Seed taxonomic generalizations if init_cond begins with a known KB entity
        init_words = init_cond.split()
        for split_len in range(len(init_words), 0, -1):
            candidate_subj = " ".join(init_words[:split_len])
            remainder = " ".join(init_words[split_len:]).strip()
            if not remainder:
                continue
            resolved_subj = self.resolve_entity(kb, candidate_subj)
            if self._entity_exists(kb, resolved_subj):
                for ancestor, inh_facts in self._collect_ancestors_with_facts(kb, resolved_subj):
                    working_memory.append((f"{ancestor} {remainder}", inh_facts))
                break

        derived: List[str] = []
        fired_rules: Set[str] = set()
        citations: List[str] = []
        used_seed_facts: List[FactTriple] = []
        seen_seed_ids: Set[str] = set()
        depth = 0
        changed = True

        while changed and depth < MAX_CHAIN_DEPTH:
            changed = False
            for rule in kb.rules:
                if rule.id in fired_rules:
                    continue
                rule_variants = _expand_rule_disjuncts(rule.condition)

                matched_support: Optional[List[FactTriple]] = None
                for mem_text, support_facts in working_memory:
                    mem_norm = _normalize_rule_operators(mem_text)
                    if not mem_norm:
                        continue
                    is_match = False
                    for variant in rule_variants:
                        if mem_norm == variant:
                            is_match = True
                            break
                        if len(mem_norm) >= 5 and (
                            (len(mem_norm.split()) >= 2 or len(variant.split()) == 1)
                            and (mem_norm in variant or variant in mem_norm)
                        ):
                            is_match = True
                            break
                    if is_match:
                        matched_support = support_facts
                        break

                if matched_support is not None:
                    fired_rules.add(rule.id)
                    for fact in matched_support:
                        if fact.id not in seen_seed_ids:
                            seen_seed_ids.add(fact.id)
                            used_seed_facts.append(fact)
                            citations.append(fact.id)
                            trace.append(
                                TraceStep(
                                    tag=fact.id,
                                    msg=f"({fact.subject}) —[{fact.predicate}]→ ({fact.object})",
                                )
                            )
                    working_memory.append((rule.conclusion, []))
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

        lit_nodes: List[str] = []
        lit_edges: List[str] = []
        seen_nodes: Set[str] = set()
        for fact in used_seed_facts:
            lit_edges.append(fact.id)
            for node in (fact.subject, fact.object):
                if node not in seen_nodes:
                    seen_nodes.add(node)
                    lit_nodes.append(node)

        rule_text_blob = " ".join(
            f"{r.condition} {r.conclusion}".lower()
            for r in kb.rules
            if r.id in fired_rules
        )
        for entity in kb.entities:
            if entity not in seen_nodes and re.search(
                rf"(?<!\w){re.escape(entity.lower())}(?!\w)", rule_text_blob
            ):
                seen_nodes.add(entity)
                lit_nodes.append(entity)

        joined = " → consequently, ".join(derived)
        return QueryResponse(
            proven=True,
            answer=f"If {init_cond}, then {joined}.",
            strategy_used="Forward Chaining (Modus Ponens)",
            citations=citations,
            depth=depth,
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _dispatch_connection(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle `How is X connected to Y?` / `Path between X and Y` queries."""
        match = CONNECTION_PATTERN.match(normalized_q)
        if not match:
            return False, None

        groups = [g for g in match.groups() if g is not None]
        raw_subj, raw_obj = groups[0], groups[1]
        subj = self.resolve_entity(kb, raw_subj)
        obj = self.resolve_entity(kb, raw_obj)
        trace.append(TraceStep(tag="BFS", msg=f"Searching shortest path: ({subj}) ↔ ({obj})"))

        if not self._entity_exists(kb, subj) or not self._entity_exists(kb, obj):
            return True, None

        if subj.lower() == obj.lower():
            return True, QueryResponse(
                proven=True,
                answer=f"{subj} is trivially connected to itself (0 hops).",
                strategy_used="Direct Entity Match",
                citations=[],
                depth=0,
                latency_ms=self._elapsed_ms(t0),
                trace=trace,
                lit_nodes=[subj],
                lit_edges=[],
            )

        directed = self.bfs_path(kb, subj, obj, ALL_PREDICATES)
        if directed:
            citations, lit_nodes, lit_edges = self._collect_proof_artifacts(directed, trace)
            steps_desc = " → ".join(
                f"{f.subject} [{f.predicate}] {f.object}" for f in directed
            )
            return True, QueryResponse(
                proven=True,
                answer=f"Path ({len(directed)} hop{'s' if len(directed) != 1 else ''}): {steps_desc}.",
                strategy_used="Shortest Directed Path BFS",
                citations=citations,
                depth=len(directed),
                latency_ms=self._elapsed_ms(t0),
                trace=trace,
                lit_nodes=lit_nodes,
                lit_edges=lit_edges,
            )

        undirected = self.bfs_undirected_path(kb, subj, obj)
        if not undirected:
            return True, None

        citations: List[str] = []
        lit_nodes: List[str] = []
        lit_edges: List[str] = []
        seen_cites: Set[str] = set()
        seen_nodes: Set[str] = set()
        segments: List[str] = []

        for fact, direction in undirected:
            if fact.id not in seen_cites:
                seen_cites.add(fact.id)
                citations.append(fact.id)
                lit_edges.append(fact.id)
            for node in (fact.subject, fact.object):
                if node not in seen_nodes:
                    seen_nodes.add(node)
                    lit_nodes.append(node)
            if direction == "forward":
                msg = f"({fact.subject}) —[{fact.predicate}]→ ({fact.object})"
                segments.append(f"{fact.subject} —[{fact.predicate}]→ {fact.object}")
            else:
                msg = f"({fact.object}) ←[{fact.predicate}]— ({fact.subject})"
                segments.append(f"{fact.object} ←[{fact.predicate}]— {fact.subject}")
            trace.append(TraceStep(tag=fact.id, msg=msg))

        return True, QueryResponse(
            proven=True,
            answer=f"Connected across {len(undirected)} hops: {'; '.join(segments)}.",
            strategy_used="Undirected Graph Path BFS",
            citations=citations,
            depth=len(undirected),
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _dispatch_is_a(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle `Is X a/an Y?` taxonomic reachability queries."""
        match = IS_A_PATTERN.match(normalized_q)
        if not match:
            return False, None

        subj = self.resolve_entity(kb, match.group(1))
        obj = self.resolve_entity(kb, match.group(2))
        trace.append(TraceStep(tag="BFS", msg=f"Searching is_a* path: ({subj}) → ({obj})"))

        path = self.bfs_path(kb, subj, obj, {"is_a"})
        if not path:
            return True, None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(path, trace)
        hop_note = f" (inferred transitively across {len(path)} hops)" if len(path) > 1 else ""
        return True, QueryResponse(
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

    def _dispatch_is_a_instances(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle `List all <Class>` / `Which entities are <Class>?` queries."""
        match = IS_A_INSTANCES_PATTERN.match(normalized_q)
        if not match:
            return False, None

        raw_target = next((g for g in match.groups() if g is not None), "")
        obj = self.resolve_entity(kb, raw_target)
        trace.append(TraceStep(tag="REVERSE", msg=f"Finding all subclasses/instances of ({obj})"))

        if not self._entity_exists(kb, obj):
            return True, None

        direct, _, facts, max_depth = self.traverse_reverse_with_inheritance(kb, obj, "is_a")
        if not direct:
            return True, None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(facts, trace)
        return True, QueryResponse(
            proven=True,
            answer=f"{obj} includes: {', '.join(direct)}.",
            strategy_used="Reverse Taxonomic BFS",
            citations=citations,
            depth=max_depth,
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
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle `What/Who does X <verb>?` queries with `is_a` inheritance."""
        match = WHAT_DOES_PATTERN.match(normalized_q)
        if not match:
            return False, None

        subj = self.resolve_entity(kb, match.group(1))
        verb_key = re.sub(r"\s+", "_", match.group(2).lower())
        pred = VERB_TO_PREDICATE.get(verb_key, verb_key)
        return True, self._run_forward_relation(kb, subj, pred, t0, trace)

    def _dispatch_passive_forward(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle `Who is <X> approved/managed/taught/led by?` queries."""
        match = PASSIVE_FORWARD_PATTERN.match(normalized_q)
        if not match:
            return False, None
        subj = self.resolve_entity(kb, match.group(1))
        return True, self._run_forward_relation(kb, subj, "approved_by", t0, trace)

    def _run_forward_relation(
        self,
        kb: KnowledgeBaseData,
        subj: str,
        pred: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Execute inheritance-aware forward traversal for `(subj, pred*, ?X)`."""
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
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle boolean verification queries (`Does X <verb> Y?`) with minimal proof."""
        match = DOES_PATTERN.match(normalized_q)
        if not match:
            return False, None

        subj = self.resolve_entity(kb, match.group(1))
        verb_key = re.sub(r"\s+", "_", match.group(2).lower())
        pred = VERB_TO_PREDICATE.get(verb_key, verb_key)
        obj = self.resolve_entity(kb, match.group(3))
        return True, self._verify_boolean_goal(kb, subj, pred, obj, t0, trace)

    def _dispatch_passive_does(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle passive boolean verification (`Is X approved/managed/taught/led by Y?`)."""
        match = PASSIVE_DOES_PATTERN.match(normalized_q)
        if not match:
            return False, None

        subj = self.resolve_entity(kb, match.group(1))
        obj = self.resolve_entity(kb, match.group(2))
        return True, self._verify_boolean_goal(kb, subj, "approved_by", obj, t0, trace)

    def _verify_boolean_goal(
        self,
        kb: KnowledgeBaseData,
        subj: str,
        pred: str,
        obj: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Prove `(subj, pred*, obj)` via shortest inheritance-aware BFS path."""
        trace.append(
            TraceStep(tag="VERIFY", msg=f"Checking boolean goal: ({subj}, {pred}*, {obj})")
        )

        path = self.bfs_path_with_inheritance(kb, subj, obj, pred)
        if not path:
            return None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(path, trace)
        return QueryResponse(
            proven=True,
            answer=f"Yes, {subj} {pred.replace('_', ' ')} {obj}.",
            strategy_used="Multi-Hop Verification" if len(path) > 1 else "Direct Fact Lookup",
            citations=citations,
            depth=len(path),
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _dispatch_reverse_what(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle reverse relation queries (`What orbits Sun?`, `Who reports to CTO?`)."""
        match = REVERSE_WHAT_PATTERN.match(normalized_q)
        if not match:
            return False, None

        verb_raw = re.sub(r"\s+", "_", match.group(1).lower())
        pred = VERB_TO_PREDICATE.get(verb_raw, verb_raw)
        raw_target = match.group(2)

        # `Who approved HR Policy?` queries the forward `approved_by` edge on HR Policy.
        if verb_raw in {"approved", "managed", "taught", "led"}:
            subj = self.resolve_entity(kb, raw_target)
            return True, self._run_forward_relation(kb, subj, pred, t0, trace)

        obj = self.resolve_entity(kb, raw_target)
        return True, self._run_reverse_relation(kb, obj, pred, t0, trace)

    def _dispatch_passive_reverse(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Tuple[bool, Optional[QueryResponse]]:
        """Handle `What is approved/managed/taught/led by <X>?` reverse queries."""
        match = PASSIVE_REVERSE_PATTERN.match(normalized_q)
        if not match:
            return False, None

        obj = self.resolve_entity(kb, match.group(1))
        return True, self._run_reverse_relation(kb, obj, "approved_by", t0, trace)

    def _run_reverse_relation(
        self,
        kb: KnowledgeBaseData,
        obj: str,
        pred: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Execute reverse graph traversal for `(?X, pred*, obj)` plus subclass inheritance."""
        trace.append(
            TraceStep(
                tag="REVERSE",
                msg=f"Searching incoming ({pred}*) edges pointing to ({obj})",
            )
        )

        direct, inherited, facts, max_depth = self.traverse_reverse_with_inheritance(
            kb, obj, pred
        )
        if not direct:
            return None

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(facts, trace)
        pred_label = pred.replace("_", " ")
        inh_suffix = f" (inherited by: {', '.join(inherited)})" if inherited else ""
        strategy = (
            "Reverse Inheritance Search"
            if inherited
            else ("Reverse Multi-Hop BFS" if max_depth > 1 else "Reverse Fact Lookup")
        )

        return QueryResponse(
            proven=True,
            answer=f"{', '.join(direct)} {pred_label} {obj}{inh_suffix}.",
            strategy_used=strategy,
            citations=citations,
            depth=max_depth,
            latency_ms=self._elapsed_ms(t0),
            trace=trace,
            lit_nodes=lit_nodes,
            lit_edges=lit_edges,
        )

    def _try_keyword_search(
        self,
        kb: KnowledgeBaseData,
        normalized_q: str,
        t0: float,
        trace: List[TraceStep],
    ) -> Optional[QueryResponse]:
        """Fallback deterministic multi-term KB search when no question template matched."""
        parsed = parse_search_query(normalized_q)
        if not parsed.terms and not parsed.qualifiers:
            return None

        matched_facts = search_facts(kb, normalized_q)
        matched_rules = search_rules(kb, normalized_q)
        matched_entities = search_entities(kb, normalized_q)

        if not matched_facts and not matched_rules:
            return None

        trace.append(
            TraceStep(
                tag="SEARCH",
                msg=(
                    f'Symbolic KB search for "{normalized_q}" matched '
                    f"{len(matched_facts)} fact(s), {len(matched_rules)} rule(s)"
                ),
            )
        )

        citations, lit_nodes, lit_edges = self._collect_proof_artifacts(
            matched_facts[:8], trace
        )
        for rule in matched_rules[:5]:
            citations.append(rule.id)
            trace.append(
                TraceStep(
                    tag=rule.id,
                    msg=f'RULE: IF "{rule.condition}" THEN "{rule.conclusion}"',
                )
            )

        if not lit_nodes and matched_entities:
            lit_nodes = matched_entities[:5]

        parts: List[str] = []
        if matched_facts:
            fact_summaries = [
                f"[{f.id}] {f.subject} {f.predicate.replace('_', ' ')} {f.object}"
                for f in matched_facts[:5]
            ]
            more_f = f" (+{len(matched_facts) - 5} more)" if len(matched_facts) > 5 else ""
            parts.append(f"Facts: {'; '.join(fact_summaries)}{more_f}")
        if matched_rules:
            rule_summaries = [
                f"[{r.id}] IF {r.condition} THEN {r.conclusion}"
                for r in matched_rules[:3]
            ]
            more_r = f" (+{len(matched_rules) - 3} more)" if len(matched_rules) > 3 else ""
            parts.append(f"Rules: {'; '.join(rule_summaries)}{more_r}")

        return QueryResponse(
            proven=True,
            answer=" | ".join(parts) + ".",
            strategy_used="Symbolic KB Search",
            citations=citations,
            depth=1,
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
