"""Deterministic symbolic search, tokenization, and relevance ranking.

Provides zero-NLP, zero-ML structured and multi-term search across:
- Fact triples (`FactTriple`), supporting field qualifiers (`id:`, `subj:`, `pred:`, `obj:`)
- Production rules (`ProductionRule`), supporting field qualifiers (`id:`, `if:`/`cond:`, `then:`/`conc:`)
- Canonical entities (`kb.entities`)

All matching and ranking uses deterministic string/token rules with exact
tie-breaking by original KB order.
"""

from dataclasses import dataclass
import re
from typing import Dict, List, Tuple

from .models import FactTriple, ProductionRule
from .parser import KnowledgeBaseData

TOKEN_PATTERN = re.compile(r'"([^"]+)"|(\S+)')

FACT_QUALIFIERS: Dict[str, str] = {
    "id": "id",
    "s": "subject",
    "subj": "subject",
    "subject": "subject",
    "p": "predicate",
    "pred": "predicate",
    "predicate": "predicate",
    "o": "object",
    "obj": "object",
    "object": "object",
}

RULE_QUALIFIERS: Dict[str, str] = {
    "id": "id",
    "if": "condition",
    "cond": "condition",
    "condition": "condition",
    "then": "conclusion",
    "conc": "conclusion",
    "conclusion": "conclusion",
}


@dataclass(frozen=True)
class ParsedSearchQuery:
    """Structured representation of a user search query."""

    raw: str
    terms: List[str]
    qualifiers: List[Tuple[str, str]]
    excluded_terms: List[str]


def normalize_search_text(value: str) -> str:
    """Lowercase text and normalize underscores/whitespace for matching."""
    return re.sub(r"\s+", " ", value.replace("_", " ").lower()).strip()


def parse_search_query(query: str) -> ParsedSearchQuery:
    """Parse quoted phrases, field qualifiers (`subj:...`), exclusions, and terms.

    Args:
        query: Raw search string from API or UI input.

    Returns:
        `ParsedSearchQuery` containing free terms, field qualifiers, and exclusions.
    """
    terms: List[str] = []
    qualifiers: List[Tuple[str, str]] = []
    excluded_terms: List[str] = []

    for match in TOKEN_PATTERN.finditer(query.strip()):
        quoted, bare = match.groups()
        if quoted is not None:
            cleaned = quoted.strip()
            if cleaned:
                terms.append(cleaned)
            continue

        token = bare.strip()
        if not token:
            continue

        if ":" in token:
            prefix, rest = token.split(":", 1)
            prefix_l = prefix.lower()
            if rest and (prefix_l in FACT_QUALIFIERS or prefix_l in RULE_QUALIFIERS):
                qualifiers.append((prefix_l, rest))
                continue

        if token.startswith("-") and len(token) > 1 and token[1].isalnum():
            excluded_terms.append(token[1:])
            continue

        terms.append(token)

    return ParsedSearchQuery(
        raw=query.strip(),
        terms=terms,
        qualifiers=qualifiers,
        excluded_terms=excluded_terms,
    )


def _score_field_match(field_value: str, needle: str) -> int:
    """Return a deterministic relevance score for `needle` against `field_value`."""
    if not needle:
        return 0
    val_norm = normalize_search_text(field_value)
    needle_norm = normalize_search_text(needle)
    if not needle_norm:
        return 0

    if val_norm == needle_norm:
        return 100
    if val_norm.startswith(needle_norm):
        return 45
    if re.search(rf"(?<!\w){re.escape(needle_norm)}(?!\w)", val_norm):
        return 25
    if needle_norm in val_norm:
        return 10
    return 0


def _score_terms_against_fields(fields: List[str], parsed: ParsedSearchQuery) -> int:
    """Check all free/excluded terms against candidate fields and return total score.

    Returns `-1` if any excluded term matches or if any required term fails to match.
    """
    combined = " ".join(normalize_search_text(f) for f in fields)

    for excl in parsed.excluded_terms:
        excl_norm = normalize_search_text(excl)
        if excl_norm and excl_norm in combined:
            return -1

    total_score = 0
    for term in parsed.terms:
        term_norm = normalize_search_text(term)
        if not term_norm:
            continue
        best = max((_score_field_match(field, term) for field in fields), default=0)
        if best == 0:
            if term_norm in combined:
                best = 5
            else:
                return -1
        total_score += best

    return total_score


def _filter_and_score_records(
    records: List[object],
    query: str,
    qualifier_map: Dict[str, str],
    extract_fields,
) -> List[object]:
    """Filter and rank KB records deterministically by qualifiers and search terms."""
    if not query or not query.strip():
        return list(records)

    parsed = parse_search_query(query)
    if not parsed.terms and not parsed.qualifiers and not parsed.excluded_terms:
        return list(records)

    scored: List[Tuple[int, int, object]] = []
    for idx, record in enumerate(records):
        field_map, all_fields = extract_fields(record)

        qual_score = 0
        qual_failed = False
        for key, val in parsed.qualifiers:
            mapped = qualifier_map.get(key)
            if not mapped:
                qual_failed = True
                break
            match_score = _score_field_match(field_map[mapped], val)
            if match_score == 0:
                qual_failed = True
                break
            qual_score += match_score + 20

        if qual_failed:
            continue

        term_score = _score_terms_against_fields(all_fields, parsed)
        if term_score < 0:
            continue

        scored.append((qual_score + term_score, -idx, record))

    scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [item[2] for item in scored]


def search_facts(kb: KnowledgeBaseData, query: str) -> List[FactTriple]:
    """Filter and rank `FactTriple` entries using deterministic symbolic matching.

    Supports multi-term AND matching, quoted phrases, `-exclusions`, underscore/space
    predicate equivalence (`is a` matches `is_a`), and field qualifiers
    (`id:`, `subj:`, `pred:`, `obj:`).
    """
    return _filter_and_score_records(
        kb.facts,
        query,
        FACT_QUALIFIERS,
        lambda fact: (
            {
                "id": fact.id,
                "subject": fact.subject,
                "predicate": fact.predicate,
                "object": fact.object,
            },
            [fact.id, fact.subject, fact.predicate, fact.object, fact.raw],
        ),
    )


def search_rules(kb: KnowledgeBaseData, query: str) -> List[ProductionRule]:
    """Filter and rank `ProductionRule` entries using deterministic symbolic matching.

    Supports multi-term AND matching, quoted phrases, `-exclusions`, and field
    qualifiers (`id:`, `if:`/`cond:`, `then:`/`conc:`).
    """
    return _filter_and_score_records(
        kb.rules,
        query,
        RULE_QUALIFIERS,
        lambda rule: (
            {
                "id": rule.id,
                "condition": rule.condition,
                "conclusion": rule.conclusion,
            },
            [rule.id, rule.condition, rule.conclusion, rule.raw],
        ),
    )


def search_entities(kb: KnowledgeBaseData, query: str) -> List[str]:
    """Filter and rank canonical KB entities matching a search query."""
    if not query or not query.strip():
        return list(kb.entities)

    parsed = parse_search_query(query)
    if not parsed.terms and not parsed.excluded_terms:
        return []

    scored: List[Tuple[int, int, int, str]] = []
    for idx, entity in enumerate(kb.entities):
        score = _score_terms_against_fields([entity], parsed)
        if score < 0:
            continue
        scored.append((score, -len(entity), -idx, entity))

    scored.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return [item[3] for item in scored]
