"""Automated unit and integration tests for the SYMBOLIC.QA Python backend."""

import unittest
from fastapi.testclient import TestClient

from backend.engine import SymbolicInferenceEngine
from backend.main import create_app
from backend.parser import clean_entity, parse_document_to_kb
from backend.presets import PRESETS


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

    def test_ranked_entity_resolution_and_reverse_path_search(self) -> None:
        uni_kb = parse_document_to_kb(PRESETS["university"]["text"])
        solar_kb = parse_document_to_kb(PRESETS["solar"]["text"])
        corp_kb = parse_document_to_kb(PRESETS["corporate"]["text"])
        engine = SymbolicInferenceEngine()

        # Punctuation-tolerant and tightest match resolution
        self.assertEqual(engine.resolve_entity(uni_kb, "BTech CSE"), "B.Tech CSE")
        self.assertEqual(engine.resolve_entity(solar_kb, "Planets"), "Planet")

        # Reverse relation + inheritance search
        orbits_sun = engine.execute(solar_kb, "What orbits Sun?")
        self.assertTrue(orbits_sun.proven)
        self.assertIn("Planet", orbits_sun.answer)
        self.assertIn("Earth", orbits_sun.answer)

        reports_cto = engine.execute(corp_kb, "Who reports to CTO?")
        self.assertTrue(reports_cto.proven)
        self.assertIn("Engineering Manager", reports_cto.answer)
        self.assertIn("Junior Engineer", reports_cto.answer)

        # Shortest-path connection search
        conn = engine.execute(uni_kb, "How is Assignment 1 connected to Core AI Course?")
        self.assertTrue(conn.proven)
        self.assertEqual(conn.depth, 2)
        self.assertIn("AID201A", conn.lit_nodes)

        # Undirected connection across solar taxonomy
        moon_sun = engine.execute(solar_kb, "What is the path between Moon and Sun?")
        self.assertTrue(moon_sun.proven)
        self.assertEqual(moon_sun.depth, 4)

    def test_minimal_does_proof_forward_disjuncts_and_keyword_fallback(self) -> None:
        uni_kb = parse_document_to_kb(PRESETS["university"]["text"])
        solar_kb = parse_document_to_kb(PRESETS["solar"]["text"])
        course_kb = parse_document_to_kb(PRESETS["course"]["text"])
        engine = SymbolicInferenceEngine()

        # Minimal boolean proof path (should NOT cite unrelated branch F8/F9)
        does_req = engine.execute(uni_kb, "Does AID201A require Programming Fundamentals?")
        self.assertTrue(does_req.proven)
        self.assertEqual(does_req.depth, 3)
        self.assertEqual(does_req.citations, ["F3", "F4", "F5"])

        # Disjunctive Modus Ponens + taxonomic rule grounding
        rag_rule = engine.execute(course_kb, "What happens if System uses RAG?")
        self.assertTrue(rag_rule.proven)
        self.assertIn("Assignment is Rejected", rag_rule.answer)

        earth_life = engine.execute(solar_kb, "What happens if Earth has Liquid Water?")
        self.assertTrue(earth_life.proven)
        self.assertIn("Planet supports Life", earth_life.answer)

        # Bare keyword search fallback works for real KB terms, rejects unknown terms
        kw_hit = engine.execute(uni_kb, "75% Attendance")
        self.assertTrue(kw_hit.proven)
        self.assertIn("F6", kw_hit.citations)
        self.assertIn("R1", kw_hit.citations)

        kw_miss = engine.execute(uni_kb, "Quantum Teleportation")
        self.assertFalse(kw_miss.proven)
        kw_partial_miss = engine.execute(uni_kb, "Medical Course")
        self.assertFalse(kw_partial_miss.proven)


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

        g3d_res = self.client.get("/graph3d.js")
        self.assertEqual(g3d_res.status_code, 200)
        self.assertIn("Graph3D", g3d_res.text)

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

    def test_enhanced_kb_facts_rules_and_unified_search_endpoints(self) -> None:
        self.client.post("/api/presets/solar/load")

        # Multi-term + exclusion + qualifier search on /api/kb/facts
        orbits_no_jup = self.client.get("/api/kb/facts", params={"q": "pred:orbits -Jupiter"})
        self.assertEqual(orbits_no_jup.status_code, 200)
        self.assertEqual(len(orbits_no_jup.json()), 2)

        space_pred = self.client.get("/api/kb/facts", params={"q": '"is a" Earth'})
        self.assertEqual(space_pred.status_code, 200)
        self.assertEqual(len(space_pred.json()), 1)
        self.assertEqual(space_pred.json()[0]["subject"], "Earth")

        # Filtered /api/kb/rules
        rules_filtered = self.client.get("/api/kb/rules", params={"q": "if:Liquid then:Life"})
        self.assertEqual(rules_filtered.status_code, 200)
        self.assertEqual(len(rules_filtered.json()), 1)

        # Unified /api/kb/search
        unified = self.client.get("/api/kb/search", params={"q": "Gas Giant"})
        self.assertEqual(unified.status_code, 200)
        u_json = unified.json()
        self.assertGreaterEqual(len(u_json["facts"]), 2)
        self.assertEqual(len(u_json["rules"]), 1)
        self.assertIn("Gas Giant", u_json["entities"])

        # Frontend includes new search inputs, 3D graph canvas, and boot loader
        html_res = self.client.get("/")
        self.assertIn('id="graph-search"', html_res.text)
        self.assertIn('id="rules-search"', html_res.text)
        self.assertIn('id="kg-3d-canvas"', html_res.text)
        self.assertIn('id="boot-loader"', html_res.text)
        self.assertIn('id="btn-fullscreen"', html_res.text)


if __name__ == "__main__":
    unittest.main()
