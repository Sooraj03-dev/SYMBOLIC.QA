"""Deterministic symbolic document parser (zero NLP, zero ML, zero RAG).

Converts raw declarative text or extracted PDF sentences into:
1. Canonical Subject-Predicate-Object fact triples (`F1`, `F2`, ...).
2. Horn-clause IF-THEN production rules (`R1`, `R2`, ...).
3. Directed labeled graph adjacency indices and degree counts.
4. Bounded SVG graph layout metadata and auto-generated query suggestions.
"""

from dataclasses import dataclass, field
import re
import time
from typing import Dict, List, Pattern, Set, Tuple

from .models import (
    AdjacencyEdge,
    FactTriple,
    GraphEdge,
    GraphNode,
    GraphPayload,
    ProductionRule,
    SuggestedQuestion,
)

# Ordered regular-expression templates from more specific phrases to general
# key-value pairs. First matching template wins to keep parsing deterministic.
PREDICATE_PATTERNS: List[Tuple[Pattern[str], str]] = [
    (re.compile(r"^(.+?)\s+(?:is\s+a|is\s+an|are)\s+(.+)$", re.IGNORECASE), "is_a"),
    (re.compile(r"^(.+?)\s+(?:requires|needs|must\s+have)\s+(.+)$", re.IGNORECASE), "requires"),
    (re.compile(r"^(.+?)\s+(?:has|have|includes|contains)\s+(.+)$", re.IGNORECASE), "has"),
    (re.compile(r"^(.+?)\s+(?:leads\s+to|causes|results\s+in)\s+(.+)$", re.IGNORECASE), "leads_to"),
    (re.compile(r"^(.+?)\s+(?:orbits)\s+(.+)$", re.IGNORECASE), "orbits"),
    (re.compile(r"^(.+?)\s+(?:belongs\s+to|part\s+of|located\s+in)\s+(.+)$", re.IGNORECASE), "belongs_to"),
    (re.compile(r"^(.+?)\s+(?:reports\s+to)\s+(.+)$", re.IGNORECASE), "reports_to"),
    (
        re.compile(r"^(.+?)\s+(?:managed\s+by|taught\s+by|led\s+by|approved\s+by)\s+(.+)$", re.IGNORECASE),
        "approved_by",
    ),
    (re.compile(r"^(.+?)\s+(?:cannot|prohibits|forbids)\s+(.+)$", re.IGNORECASE), "prohibits"),
    (re.compile(r"^(.+?)\s+(?:accepts)\s+(.+)$", re.IGNORECASE), "accepts"),
    (re.compile(r"^(.+?)\s+(?:generates|evaluates|grants)\s+(.+)$", re.IGNORECASE), "grants"),
    (re.compile(r"^([^:]{2,35}):\s*(.{2,65})$"), "has_value"),
]

RULE_PATTERN: Pattern[str] = re.compile(r"^IF\s+(.+?)\s+THEN\s+(.+)$", re.IGNORECASE)
SENTENCE_SPLIT_PATTERN: Pattern[str] = re.compile(r"(?<=[.!?])\s+(?=[A-Z])")
# Strip list bullet markers ("- ", "• ", "* ") or numbered list prefixes ("1. ", "2) ")
# ONLY when digits are followed by '.' or ')' plus whitespace/EOL so numeric literals
# like "15 Marks", "160 Credits", "75% Attendance", and "9.0 CGPA" remain intact.
LEADING_BULLET_PATTERN: Pattern[str] = re.compile(r"^(?:\s*(?:[-•*]|\d+[.)](?=\s|$)))+\s*")
TRAILING_PUNCT_PATTERN: Pattern[str] = re.compile(r"[\s.,;:!?]+$")
MULTI_SPACE_PATTERN: Pattern[str] = re.compile(r"\s+")

MAX_GRAPH_NODES: int = 28


@dataclass
class KnowledgeBaseData:
    """In-memory formal Knowledge Base constructed from a single document."""

    source_name: str = "custom"
    page_count: int = 1
    char_count: int = 0
    parse_time_ms: float = 0.0
    raw_text: str = ""
    facts: List[FactTriple] = field(default_factory=list)
    rules: List[ProductionRule] = field(default_factory=list)
    entities: List[str] = field(default_factory=list)
    adj: Dict[str, List[AdjacencyEdge]] = field(default_factory=dict)
    rev_adj: Dict[str, List[AdjacencyEdge]] = field(default_factory=dict)
    in_degree: Dict[str, int] = field(default_factory=dict)
    out_degree: Dict[str, int] = field(default_factory=dict)


def clean_entity(raw: str) -> str:
    """Normalize an entity or clause by stripping list markers and stray punctuation.

    Args:
        raw: Uncleaned entity or clause fragment captured by a grammar pattern.

    Returns:
        Trimmed single-spaced string with list prefixes and trailing punctuation removed.
    """
    cleaned = LEADING_BULLET_PATTERN.sub("", raw)
    cleaned = TRAILING_PUNCT_PATTERN.sub("", cleaned)
    cleaned = MULTI_SPACE_PATTERN.sub(" ", cleaned)
    return cleaned.strip()


def normalize_pdf_text(raw_text: str) -> str:
    """Normalize flat PDF text streams into line-delimited sentences.

    Args:
        raw_text: Concatenated text extracted across PDF pages.

    Returns:
        Text formatted with one sentence per line for deterministic parsing.
    """
    collapsed = MULTI_SPACE_PATTERN.sub(" ", raw_text).strip()
    return re.sub(r"([.!?])\s+", r"\1\n", collapsed)


def segment_text(raw_text: str) -> List[str]:
    """Split raw document text into candidate declarative lines.

    Args:
        raw_text: Raw user-edited, preset, or PDF-extracted document text.

    Returns:
        Ordered list of non-comment lines longer than 3 characters.
    """
    lines: List[str] = []
    for block in re.split(r"\n+", raw_text):
        for sentence in SENTENCE_SPLIT_PATTERN.split(block):
            candidate = sentence.strip()
            if len(candidate) > 3 and not candidate.startswith("#"):
                lines.append(candidate)
    return lines


def parse_document_to_kb(
    raw_text: str,
    source_name: str = "custom",
    page_count: int = 1,
    normalize_pdf: bool = False,
) -> KnowledgeBaseData:
    """Deterministically parse structured text into a formal Knowledge Base.

    Applies Horn-clause rule matching (`IF ... THEN ...`) before ordered
    triple templates. Duplicate facts (case-insensitive on subject, predicate,
    object) and self-loops are discarded to keep the graph clean.

    Args:
        raw_text: Input document text.
        source_name: Origin label or uploaded filename.
        page_count: Number of pages in the source document.
        normalize_pdf: Whether to collapse whitespace and segment inline PDF sentences.

    Returns:
        Populated `KnowledgeBaseData` instance containing facts, rules, and graph indices.
    """
    t0 = time.perf_counter()
    processed_text = normalize_pdf_text(raw_text) if normalize_pdf else raw_text
    raw_lines = segment_text(processed_text)

    facts: List[FactTriple] = []
    rules: List[ProductionRule] = []
    seen_facts: Set[str] = set()
    entities: List[str] = []
    entity_seen: Set[str] = set()
    adj: Dict[str, List[AdjacencyEdge]] = {}
    rev_adj: Dict[str, List[AdjacencyEdge]] = {}
    in_degree: Dict[str, int] = {}
    out_degree: Dict[str, int] = {}

    fact_counter = 1
    rule_counter = 1

    def register_entity(name: str) -> None:
        if name not in entity_seen:
            entity_seen.add(name)
            entities.append(name)

    def add_fact(s_raw: str, predicate: str, o_raw: str, raw_clause: str) -> None:
        nonlocal fact_counter
        subj = clean_entity(s_raw)
        obj = clean_entity(o_raw)

        # Length guards prevent accidental matches on malformed multi-sentence blobs.
        if (
            not subj
            or not obj
            or len(subj) > 55
            or len(obj) > 65
            or subj.lower() == obj.lower()
        ):
            return

        dedup_key = f"{subj.lower()}|{predicate}|{obj.lower()}"
        if dedup_key in seen_facts:
            return
        seen_facts.add(dedup_key)

        fact_id = f"F{fact_counter}"
        fact_counter += 1

        facts.append(
            FactTriple(
                id=fact_id,
                subject=subj,
                predicate=predicate,
                object=obj,
                raw=raw_clause,
            )
        )
        register_entity(subj)
        register_entity(obj)

        adj.setdefault(subj, []).append(
            AdjacencyEdge(predicate=predicate, object=obj, factId=fact_id)
        )
        rev_adj.setdefault(obj, []).append(
            AdjacencyEdge(predicate=predicate, object=subj, factId=fact_id)
        )
        out_degree[subj] = out_degree.get(subj, 0) + 1
        in_degree[obj] = in_degree.get(obj, 0) + 1

    for line in raw_lines:
        clean_line = line.rstrip(".").strip()

        rule_match = RULE_PATTERN.match(clean_line)
        if rule_match:
            rules.append(
                ProductionRule(
                    id=f"R{rule_counter}",
                    condition=clean_entity(rule_match.group(1)),
                    conclusion=clean_entity(rule_match.group(2)),
                    raw=clean_line,
                )
            )
            rule_counter += 1
            continue

        for pattern, predicate in PREDICATE_PATTERNS:
            triple_match = pattern.match(clean_line)
            if triple_match:
                add_fact(
                    triple_match.group(1),
                    predicate,
                    triple_match.group(2),
                    clean_line,
                )
                break

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return KnowledgeBaseData(
        source_name=source_name,
        page_count=page_count,
        char_count=len(processed_text),
        parse_time_ms=elapsed_ms,
        raw_text=processed_text,
        facts=facts,
        rules=rules,
        entities=entities,
        adj=adj,
        rev_adj=rev_adj,
        in_degree=in_degree,
        out_degree=out_degree,
    )


def build_graph_payload(
    kb: KnowledgeBaseData,
    max_nodes: int = MAX_GRAPH_NODES,
) -> GraphPayload:
    """Build bounded node and edge structures for Knowledge Graph visualization.

    Caps rendered entities at `max_nodes` so large uploaded PDFs remain legible
    in the SVG canvas.

    Args:
        kb: Populated Knowledge Base data.
        max_nodes: Maximum number of entity nodes to expose for graph rendering.

    Returns:
        `GraphPayload` with root annotations and edges restricted to displayed nodes.
    """
    display_entities = kb.entities[:max_nodes]
    entity_set = set(display_entities)

    nodes = [
        GraphNode(
            id=entity,
            isRoot=(kb.in_degree.get(entity, 0) == 0 and kb.out_degree.get(entity, 0) > 0),
        )
        for entity in display_entities
    ]

    edges = [
        GraphEdge(
            id=fact.id,
            source=fact.subject,
            target=fact.object,
            predicate=fact.predicate,
        )
        for fact in kb.facts
        if fact.subject in entity_set and fact.object in entity_set
    ]

    return GraphPayload(
        nodes=nodes,
        edges=edges,
        truncated=len(kb.entities) > max_nodes,
    )


def generate_suggested_questions(kb: KnowledgeBaseData) -> List[SuggestedQuestion]:
    """Generate up to five representative queries grounded in the active KB.

    Covers multi-hop/inheritance chains, Modus Ponens rules, taxonomic checks,
    entity profile summaries, and a Closed-World rejection probe.

    Args:
        kb: Active Knowledge Base data.

    Returns:
        List of up to 5 `SuggestedQuestion` prompts with category tags.
    """
    suggestions: List[SuggestedQuestion] = []

    req_fact = next((f for f in kb.facts if f.predicate == "requires"), None)
    if req_fact:
        child = next(
            (f for f in kb.facts if f.predicate == "is_a" and f.object == req_fact.subject),
            None,
        )
        if child:
            suggestions.append(
                SuggestedQuestion(q=f"What does {child.subject} require?", tag="Multi-Hop")
            )
        else:
            suggestions.append(
                SuggestedQuestion(q=f"What does {req_fact.subject} require?", tag="Chain")
            )

    if kb.rules:
        suggestions.append(
            SuggestedQuestion(
                q=f"What happens if {kb.rules[0].condition}?",
                tag="Modus Ponens",
            )
        )

    is_a_fact = next((f for f in kb.facts if f.predicate == "is_a"), None)
    if is_a_fact:
        suggestions.append(
            SuggestedQuestion(
                q=f"Is {is_a_fact.subject} a {is_a_fact.object}?",
                tag="Direct",
            )
        )

    if kb.entities:
        suggestions.append(
            SuggestedQuestion(q=f"Tell me about {kb.entities[0]}", tag="Profile")
        )

    root_entity = kb.entities[0] if kb.entities else "System"
    suggestions.append(
        SuggestedQuestion(
            q=f"Does {root_entity} require Quantum Teleportation?",
            tag="Closed-World",
        )
    )

    return suggestions[:5]
