"""Automated unit and integration tests for the SYMBOLIC.QA Python backend."""

import unittest
from fastapi.testclient import TestClient

from backend.engine import SymbolicInferenceEngine
from backend.main import create_app
from backend.parser import clean_entity, parse_document_to_kb


class TestSymbolicParserAndEngine(unittest.TestCase):
    """Verify deterministic parsing and symbolic reasoning edge cases."""

    def test_clean_entity_preserves_numeric_values_and_strips_bullets(self) -> None:
        self.assertEqual(clean_entity("15 Marks."), "15 Marks")
        self.assertEqual(clean_entity("160 Credits."), "160 Credits")
        self.assertEqual(clean_entity("75% Attendance"), "75% Attendance")
        self.assertEqual(clean_entity("9.0 CGPA"), "9.0 CGPA")
        self.assertEqual(clean_entity("1. B.Tech CSE"), "B.Tech CSE")
        self.assertEqual(clean_entity("2) Core AI Course"), "Core AI Course")
        self.assertEqual(clean_entity("- Undergraduate Programme"), "Undergraduate Programme")

    def test_closed_world_does_not_collapse_unknown_qualifiers(self) -> None:
        kb = parse_document_to_kb("AID201A is a Course.\nCourse requires Logic.")
        engine = SymbolicInferenceEngine()
        res = engine.execute(kb, "Is AID201A a Medical Course?")
        self.assertFalse(res.proven)
        self.assertEqual(res.citations, [])
        self.assertIn("Insufficient Knowledge", res.answer)

    def test_strategy_overrides_forward_and_bfs(self) -> None:
        kb = parse_document_to_kb(
            "AID201A is a Core AI Course.\n"
            "Core AI Course requires Data Structures.\n"
            "IF Attendance is below 75% THEN Student is Detained."
        )
        engine = SymbolicInferenceEngine()

        bfs_only = engine.execute(kb, "What happens if Attendance is below 75%?", strategy="bfs")
        self.assertFalse(bfs_only.proven)

        fwd_direct = engine.execute(kb, "Attendance is below 75%", strategy="forward")
        self.assertTrue(fwd_direct.proven)
        self.assertEqual(fwd_direct.citations, ["R1"])

        prof = engine.execute(kb, "AID201A", strategy="profile")
        self.assertTrue(prof.proven)
        self.assertEqual(prof.citations, ["F1"])


class TestFastAPIEndpoints(unittest.TestCase):
    """Verify all HTTP API routes, static serving, and full benchmark suite."""

    def setUp(self) -> None:
        self.app = create_app()
        self.client = TestClient(self.app)

    def test_frontend_and_static_serving(self) -> None:
        root_res = self.client.get("/")
        self.assertEqual(root_res.status_code, 200)
        self.assertIn("SYMBOLIC.QA", root_res.text)

        js_res = self.client.get("/app.js")
        self.assertEqual(js_res.status_code, 200)
        self.assertIn("apiFetch", js_res.text)

        static_js_res = self.client.get("/static/app.js")
        self.assertEqual(static_js_res.status_code, 200)

    def test_health_and_presets_endpoints(self) -> None:
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        h_json = health.json()
        self.assertEqual(h_json["status"], "ok")
        self.assertGreater(h_json["facts_count"], 0)

        presets = self.client.get("/api/presets")
        self.assertEqual(presets.status_code, 200)
        keys = {item["key"] for item in presets.json()}
        self.assertEqual(keys, {"university", "solar", "corporate", "course"})

        missing = self.client.post("/api/presets/unknown_domain/load")
        self.assertEqual(missing.status_code, 404)

    def test_preset_load_facts_filter_rules_and_query(self) -> None:
        solar = self.client.post("/api/presets/solar/load")
        self.assertEqual(solar.status_code, 200)
        s_json = solar.json()
        self.assertEqual(s_json["source_name"], "preset:solar")
        self.assertGreaterEqual(len(s_json["facts"]), 10)
        self.assertEqual(len(s_json["rules"]), 2)

        facts_filtered = self.client.get("/api/kb/facts", params={"q": "orbits"})
        self.assertEqual(facts_filtered.status_code, 200)
        self.assertEqual(len(facts_filtered.json()), 3)

        rules_res = self.client.get("/api/kb/rules")
        self.assertEqual(rules_res.status_code, 200)
        self.assertEqual(len(rules_res.json()), 2)

        q_res = self.client.post(
            "/api/query",
            json={"query": "What does Earth orbit?", "strategy": "auto"},
        )
        self.assertEqual(q_res.status_code, 200)
        q_json = q_res.json()
        self.assertTrue(q_json["proven"])
        self.assertIn("Sun", q_json["answer"])
        self.assertTrue(len(q_json["lit_nodes"]) > 0)
        self.assertTrue(len(q_json["lit_edges"]) > 0)

    def test_custom_kb_build_and_pdf_normalization(self) -> None:
        build_res = self.client.post(
            "/api/kb/build",
            json={
                "text": "Alice is a Student.   Student requires 75% Attendance. IF Attendance is low THEN Warning is Issued.",
                "source_name": "policy.pdf",
                "page_count": 2,
                "normalize_pdf": True,
            },
        )
        self.assertEqual(build_res.status_code, 200)
        b_json = build_res.json()
        self.assertEqual(b_json["source_name"], "policy.pdf")
        self.assertEqual(b_json["page_count"], 2)
        self.assertEqual(len(b_json["facts"]), 2)
        self.assertEqual(len(b_json["rules"]), 1)

        kb_res = self.client.get("/api/kb")
        self.assertEqual(kb_res.status_code, 200)
        self.assertEqual(kb_res.json()["source_name"], "policy.pdf")

        empty_query = self.client.post("/api/query", json={"query": "   ", "strategy": "auto"})
        self.assertEqual(empty_query.status_code, 400)

    def test_evaluation_benchmark_passes_all_9_cases(self) -> None:
        cases_res = self.client.get("/api/evaluate/cases")
        self.assertEqual(cases_res.status_code, 200)
        self.assertEqual(len(cases_res.json()), 9)

        eval_res = self.client.post("/api/evaluate")
        self.assertEqual(eval_res.status_code, 200)
        report = eval_res.json()
        self.assertEqual(report["metrics"]["total_cases"], 9)
        self.assertEqual(report["metrics"]["passed_cases"], 9)
        self.assertEqual(report["metrics"]["accuracy"], 100)
        self.assertEqual(report["metrics"]["precision"], 100)
        self.assertEqual(report["metrics"]["recall"], 100)
        self.assertEqual(report["metrics"]["f1_score"], "1.00")
        self.assertEqual(report["metrics"]["hallucination_rate"], 0)
        for case in report["results"]:
            self.assertTrue(case["passed"], f"Case {case['id']} failed: {case}")


if __name__ == "__main__":
    unittest.main()
