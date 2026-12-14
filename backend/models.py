"""Pydantic data contracts for the SYMBOLIC.QA FastAPI service.

All request payloads, Knowledge Base entities, proof traces, graph structures,
and evaluation benchmark metrics are explicitly typed here for validation and
automatic OpenAPI schema generation.
"""

from typing import Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class FactTriple(BaseModel):
    """Represents an atomic Subject-Predicate-Object fact triple."""

    id: str = Field(..., description="Deterministic fact identifier (e.g., F1).")
    subject: str = Field(..., description="Subject entity name.")
    predicate: str = Field(..., description="Normalized relationship predicate.")
    object: str = Field(..., description="Target object or literal value.")
    raw: str = Field(..., description="Original source clause without trailing period.")


class ProductionRule(BaseModel):
    """Represents a Horn-clause IF-THEN production rule for Modus Ponens."""

    id: str = Field(..., description="Deterministic rule identifier (e.g., R1).")
    condition: str = Field(..., description="Antecedent condition clause.")
    conclusion: str = Field(..., description="Consequent conclusion clause.")
    raw: str = Field(..., description="Original source rule string.")


class AdjacencyEdge(BaseModel):
    """Directed edge stored in the Knowledge Base adjacency list."""

    predicate: str
    object: str
    factId: str


class GraphNode(BaseModel):
    """Serializable node metadata for frontend Knowledge Graph layout."""

    id: str
    isRoot: bool


class GraphEdge(BaseModel):
    """Serializable edge metadata connecting Knowledge Graph nodes."""

    id: str
    source: str
    target: str
    predicate: str


class GraphPayload(BaseModel):
    """Bounded graph representation for SVG rendering."""

    nodes: List[GraphNode]
    edges: List[GraphEdge]
    truncated: bool = Field(
        False,
        description="True when total entities exceed the visual node cap.",
    )


class SuggestedQuestion(BaseModel):
    """Auto-generated sample query grounded in the active Knowledge Base."""

    q: str
    tag: str


class KBBuildRequest(BaseModel):
    """Request body for parsing raw document text into a Knowledge Base."""

    text: str = Field(..., description="Raw document or extracted PDF text.")
    source_name: str = Field(
        default="custom",
        description="Display label or filename for the source document.",
    )
    page_count: int = Field(
        default=1,
        ge=1,
        description="Number of pages extracted from an uploaded document.",
    )
    normalize_pdf: bool = Field(
        default=False,
        description="If True, normalizes whitespace and segments PDF text streams.",
    )


class KBResponse(BaseModel):
    """Full Knowledge Base state returned after build, preset load, or fetch."""

    source_name: str
    page_count: int
    char_count: int
    parse_time_ms: float
    raw_text: str
    facts: List[FactTriple]
    rules: List[ProductionRule]
    entities: List[str]
    adj: Dict[str, List[AdjacencyEdge]]
    inDegree: Dict[str, int]
    outDegree: Dict[str, int]
    graph: GraphPayload
    suggested_questions: List[SuggestedQuestion]


class PresetInfo(BaseModel):
    """Metadata and raw text for a built-in domain preset."""

    key: str
    label: str
    text: str


class QueryRequest(BaseModel):
    """Request body for executing a symbolic query against the active KB."""

    query: str = Field(..., min_length=1, description="Natural-template query string.")
    strategy: Literal["auto", "forward", "bfs", "profile"] = Field(
        default="auto",
        description="Inference strategy override or automatic dispatch.",
    )


class TraceStep(BaseModel):
    """Single deterministic step in a formal reasoning proof trace."""

    tag: str
    msg: str


class QueryResponse(BaseModel):
    """Grounded symbolic inference response with formal proof citations."""

    proven: bool
    answer: str
    strategy_used: str
    citations: List[str]
    depth: int
    latency_ms: float
    trace: List[TraceStep]
    lit_nodes: List[str]
    lit_edges: List[str]


class EvalCase(BaseModel):
    """Single ground-truth evaluation test case."""

    id: int
    q: str
    cat: str
    exp: str
    shouldProve: bool


class EvalCaseResult(BaseModel):
    """Execution outcome for one benchmark test case."""

    id: int
    q: str
    cat: str
    exp: str
    shouldProve: bool
    actual_answer: str
    proven: bool
    passed: bool
    latency_ms: float
    strategy_used: str
    citations: List[str]


class CategoryStat(BaseModel):
    """Pass-rate aggregation for a single reasoning category."""

    category: str
    passed: int
    total: int
    pass_rate: int


class EvalMetrics(BaseModel):
    """Aggregate benchmark KPI metrics."""

    total_cases: int
    passed_cases: int
    accuracy: int
    precision: int
    recall: int
    f1_score: str
    hallucination_rate: int
    avg_latency_ms: float


class EvalRunResponse(BaseModel):
    """Complete evaluation benchmark report."""

    preset_key: str
    metrics: EvalMetrics
    categories: List[CategoryStat]
    results: List[EvalCaseResult]


class KBSearchResponse(BaseModel):
    """Unified ranked search results across facts, rules, and entities."""

    query: str
    total_matches: int
    facts: List[FactTriple]
    rules: List[ProductionRule]
    entities: List[str]


class HealthResponse(BaseModel):
    """Service health and active Knowledge Base summary."""

    status: str
    service: str
    version: str
    source_name: str
    facts_count: int
    rules_count: int
    entities_count: int
