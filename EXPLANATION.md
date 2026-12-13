# System Design & Architecture Explanation (`EXPLANATION.md`)

## 1. Architectural Shift: From Single-File Client JS to FastAPI + Frontend Separation

Originally, **SYMBOLIC.QA** operated as a single monolithic HTML document combining presentation, PDF text extraction, regex-based symbolic parsing, graph state, inference logic, and benchmark grading inside browser JavaScript. While portable, mixing domain reasoning with UI rendering prevents programmatic API access, automated backend testing, clean state isolation, and scalable reuse.

Upgrading to a **Python FastAPI + Uvicorn backend** establishes a clean two-tier architecture:

1. **Backend (`backend/`)**: Owns all business logic, deterministic parsing, formal Knowledge Base indexing, graph-traversal inference, Modus Ponens rule firing, Closed-World validation, and benchmark computation.
2. **Frontend (`frontend/`)**: Remains dedicated to the monochrome Swiss presentation layer, client-side PDF.js page extraction, interactive SVG Knowledge Graph layout/physics (`Force`, `Hierarchical`, `Circular`), animated active path particles, and progressive proof-trace rendering.

---

## 2. Why the Python Backend Is Structured This Way

Each module inside `backend/` has a single, cohesive responsibility:

- **`models.py` (Strict Data Contracts)**: Defines Pydantic v2 models (`FactTriple`, `ProductionRule`, `KBResponse`, `QueryResponse`, `EvalRunResponse`) so every boundary between HTTP JSON and Python logic is strongly typed, validated automatically, and documented in OpenAPI (`/docs`).
- **`presets.py` (Domain Fixtures & Ground Truth)**: Isolates the 4 sample domains (`university`, `solar`, `corporate`, `course`) and 9 benchmark test cases (`EVAL_CASES`) from execution code.
- **`parser.py` (Deterministic Compiler)**: Separates text normalization, sentence segmentation, Horn-clause rule matching, triple extraction, graph bounding (`MAX_GRAPH_NODES = 28`), and suggested-question generation from stateful storage.
- **`engine.py` (Stateless Inference Engine)**: Implements `SymbolicInferenceEngine` purely as operations over an immutable-per-query `KnowledgeBaseData` snapshot, avoiding hidden side effects during deduction.
- **`state.py` (Thread-Safe State Coordinator)**: Wraps the active Knowledge Base with a `threading.RLock` inside `KnowledgeBaseStore`, ensuring concurrent requests read consistent snapshots and allowing `/api/evaluate` to benchmark an isolated `university` KB without clobbering the user's loaded workspace document.
- **`routes.py` & `main.py` (Transport & Serving Layer)**: Exposes RESTful `/api/*` endpoints, configures CORS cleanly for local or separated frontend origins, and serves `frontend/index.html` and `frontend/app.js` directly from Uvicorn so the app runs out of the box with a single command.

---

## 3. Core Logic Walkthrough

### A. Deterministic Symbolic Parser (`backend/parser.py`)

1. **PDF & Text Normalization (`normalize_pdf_text`, `segment_text`)**:
   - When `normalize_pdf=True` (for `.pdf` uploads extracted via PDF.js), whitespace runs are collapsed and sentence terminators followed by whitespace are split onto separate lines.
   - `segment_text` splits on newlines and sentence boundaries `(?<=[.!?])\s+(?=[A-Z])`, ignoring empty strings (`len <= 3`) and `#` comments.

2. **Safe Entity Cleaning (`clean_entity`)**:
   - Strips leading list markers (`- `, `• `, `* `) and numbered bullet prefixes (`1. `, `2) `) **only** when digits are followed by `.` or `)` plus whitespace or end-of-line:
     ```python
     LEADING_BULLET_PATTERN = re.compile(r"^(?:\s*(?:[-•*]|\d+[.)](?=\s|$)))+\s*")
     ```
   - **Design Improvement over Original JS**: The original regex `^[\s\-•*0-9.)]+` stripped numeric values at the start of entity objects (turning `"15 Marks"` into `"Marks"` and `"160 Credits"` into `"Credits"`), which caused direct-lookup and inheritance benchmark tests to fail. Restricting digit stripping to actual list markers preserves `"15 Marks"`, `"160 Credits"`, `"75% Attendance"`, and `"9.0 CGPA"`.

3. **Ordered Rule & Triple Extraction (`parse_document_to_kb`)**:
   - **Rules first**: Lines matching `^IF\s+(.+?)\s+THEN\s+(.+)$` become `ProductionRule` objects (`R1`, `R2`, ...).
   - **Facts second**: Remaining lines are tested against 12 compiled `PREDICATE_PATTERNS` (`is_a`, `requires`, `has`, `leads_to`, `orbits`, `belongs_to`, `reports_to`, `approved_by`, `prohibits`, `accepts`, `grants`, `has_value`). First match wins.
   - **Graph Indexing**: Valid triples (length-bounded, non-self-loop, case-insensitively deduplicated) populate `facts`, `entities`, `adj` (forward adjacency list), `in_degree`, and `out_degree`.

---

### B. Symbolic Inference Engine (`backend/engine.py`)

Given `(query_text, strategy)`, `SymbolicInferenceEngine.execute` decomposes the query and returns a `QueryResponse` with formal citations and graph highlight targets:

1. **Entity Grounding (`resolve_entity`)**:
   - Strips optional leading articles (`the`, `a`, `an`) and checks exact case-insensitive match against `kb.entities`.
   - Falls back to substring inclusion (`target in entity`). Superstring matching (`entity in target`) is enabled **only** for entity profile queries (`allow_superstring=True`), preventing negative qualifiers like `"Medical Course"` from collapsing onto a shorter entity like `"Course"` under Closed-World verification.

2. **Strategy 1 — Entity Profile Summary (`_try_profile`)**:
   - Triggered by `"Tell me about X"`, `"What is X?"`, `"Describe X"`, or `strategy="profile"`.
   - Gathers all outgoing and incoming `FactTriple` records for the resolved entity, records their IDs and nodes, and formats a deterministic summary.

3. **Strategy 2 — Forward Chaining / Modus Ponens (`_try_forward_chaining`)**:
   - Triggered by `"What happens if <condition>?"` or `strategy="forward"`.
   - Seeds `working_memory` with the antecedent condition and iteratively fires unfired `IF-THEN` rules whose conditions match working memory (adding each rule's conclusion back into working memory) up to `MAX_CHAIN_DEPTH = 6` or fixpoint.
   - Example on the University preset: `"Attendance is below 75%"` fires `R1` (`Student is Detained`), which triggers `R2` (`Final Exam is Blocked`).

4. **Strategy 3 — Taxonomic Reachability (`_dispatch_is_a` + `bfs_path`)**:
   - Triggered by `"Is X a/an Y?"`.
   - Runs Breadth-First Search (`collections.deque`) exclusively over `is_a` edges to find the shortest directed proof path from subject `X` to class `Y`.

5. **Strategy 4 & 5 — Inheritance-Aware Traversal (`traverse_with_inheritance`)**:
   - Powers both `"What/Who does X <verb>?"` (`_dispatch_what_does`) and `"Does X <verb> Y?"` (`_dispatch_does`).
   - Maintains a BFS queue `(node, depth, pending_is_a_facts, inherited_flag)`.
   - Follows `is_a` edges upward to inherit superclass facts, and follows transitive predicates (`requires`, `reports_to`, `belongs_to`, `leads_to`) across multiple hops.
   - **Clean Proof Attribution**: `pending_is_a_facts` are committed to `proof_facts` **only** when a branch actually reaches a `target_pred` edge, avoiding spurious citations from dead-end inheritance branches.

6. **Closed-World Assumption Rejection (`_cwa_rejection`)**:
   - If none of the active strategies yields a complete formal proof, the engine returns `proven=False`, empty citations, and `"Insufficient Knowledge / Cannot Be Derived..."` — guaranteeing **0% hallucination**.

---

## 4. Automated Evaluation Suite (`KnowledgeBaseStore.run_evaluation`)

`POST /api/evaluate` parses the `university` preset into an isolated `KnowledgeBaseData` instance and executes all 9 `EVAL_CASES` spanning:
- **Direct Lookup** (3 queries)
- **Inheritance** (1 query)
- **Multi-Hop BFS** (1 query)
- **Modus Ponens** (2 queries)
- **Closed-World Rejection** (2 negative queries)

Positive queries pass when `proven=True` and the expected substring appears in the grounded answer; negative queries pass when `proven=False`. From True Positives (`tp`), False Positives (`fp`), and False Negatives (`fn`), the backend computes exact **Accuracy**, **Precision**, **Recall**, **F1-Score**, **Hallucination Rate**, and **Average Latency (ms)**.
