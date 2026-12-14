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
    KBSearchResponse,
    PresetInfo,
    ProductionRule,
    QueryRequest,
    QueryResponse,
)
from .presets import EVAL_CASES, PRESETS
from .search import search_entities, search_facts, search_rules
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
    summary="Filter and rank extracted fact triples",
)
def list_facts(
    q: Optional[str] = Query(
        default=None,
        description="Deterministic multi-term or field-qualified filter (e.g., 'subj:AID201A', 'pred:requires').",
    ),
) -> List[FactTriple]:
    """Return extracted fact triples, optionally filtered and ranked by query terms.

    Args:
        q: Optional search query supporting multi-term AND, quoted phrases,
            exclusions (`-term`), and qualifiers (`id:`, `subj:`, `pred:`, `obj:`).

    Returns:
        Matching list of `FactTriple` entries ordered by relevance.
    """
    kb = kb_store.get_raw_kb()
    if not q or not q.strip():
        return kb.facts
    return search_facts(kb, q)


@router.get(
    "/kb/rules",
    response_model=List[ProductionRule],
    summary="List or filter extracted production rules",
)
def list_rules(
    q: Optional[str] = Query(
        default=None,
        description="Optional deterministic filter (e.g., 'if:Attendance', 'then:Detained').",
    ),
) -> List[ProductionRule]:
    """Return Horn-clause IF-THEN production rules, optionally filtered by query terms.

    Args:
        q: Optional search query supporting multi-term AND and qualifiers
            (`id:`, `if:`/`cond:`, `then:`/`conc:`).

    Returns:
        Matching list of `ProductionRule` objects ordered by relevance.
    """
    kb = kb_store.get_raw_kb()
    if not q or not q.strip():
        return kb.rules
    return search_rules(kb, q)


@router.get(
    "/kb/search",
    response_model=KBSearchResponse,
    summary="Unified symbolic search across facts, rules, and entities",
)
def search_kb(
    q: str = Query(..., min_length=1, description="Search query string."),
) -> KBSearchResponse:
    """Search facts, production rules, and canonical entities deterministically."""
    cleaned = q.strip()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Search query must not be empty.")
    kb = kb_store.get_raw_kb()
    facts = search_facts(kb, cleaned)
    rules = search_rules(kb, cleaned)
    entities = search_entities(kb, cleaned)
    return KBSearchResponse(
        query=cleaned,
        total_matches=len(facts) + len(rules) + len(entities),
        facts=facts,
        rules=rules,
        entities=entities,
    )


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
