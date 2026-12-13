# SYMBOLIC.QA — Pure Symbolic AI Document Question Answering System (AID201A)

**SYMBOLIC.QA** is a deterministic, zero-NLP, zero-ML, zero-RAG Document Question Answering system built on classical **Good Old-Fashioned AI (GOFAI)**. It pairs a **FastAPI + Uvicorn Python backend** (symbolic parser, formal Knowledge Base, BFS + taxonomic inheritance graph traversal, Modus Ponens forward chaining, Closed-World Assumption verification, and automated evaluation suite) with an interactive **monochrome Swiss frontend** featuring PDF.js extraction and a force-directed/hierarchical/circular SVG Knowledge Graph.

---

## Project Overview

- **Zero Statistical NLP / LLMs / Embeddings**: Every parsed triple, rule, and deduction uses deterministic regular-expression templates and formal graph/rule algorithms.
- **0% Hallucination Guarantee**: Any query lacking a formal proof chain is explicitly rejected under the **Closed-World Assumption (CWA)**.
- **Full Proof Traceability**: Every answer cites exact Fact IDs (`[F1]`, `[F2]`) and Rule IDs (`[R1]`, `[R2]`), streams a step-by-step reasoning log, and animates active proof paths in the Knowledge Graph.
- **Client-Side PDF.js + Server-Side Symbolic Engine**: Uploaded `.pdf` and `.txt` files are extracted in the browser and dispatched to FastAPI for deterministic Knowledge Base construction.

---

## Folder Structure

```text
symbolic-qa-aid201a/
├── backend/
│   ├── __init__.py       # Package marker
│   ├── engine.py         # SymbolicInferenceEngine (Profile, Modus Ponens, BFS, Inheritance, CWA)
│   ├── main.py           # FastAPI app factory, CORS middleware, static file serving, Uvicorn entrypoint
│   ├── models.py         # Pydantic v2 schemas for API requests and responses
│   ├── parser.py         # Deterministic regex parser, graph payload builder, query suggester
│   ├── presets.py        # Four built-in domain presets & 9 evaluation benchmark test cases
│   ├── routes.py         # REST endpoints under /api/*
│   └── state.py          # Thread-safe KnowledgeBaseStore & benchmark runner
├── frontend/
│   ├── app.js            # API client, PDF.js upload handler, SVG graph physics/layouts, UI controller
│   └── index.html        # Monochrome Swiss UI layout, Tailwind config, CSS animations
├── tests/
│   └── test_api.py       # Automated unit & integration tests (parser, engine, all HTTP endpoints)
├── .gitignore            # Excludes virtualenvs, caches, .env, node_modules, OS temp files
├── EXPLANATION.md        # Detailed architectural rationale and algorithm walkthrough
├── README.md             # Setup, execution, and API documentation
└── requirements.txt      # Pinned Python dependencies
```

---

## Architecture & Data Flow

```mermaid
flowchart LR
    U["User Browser (PDF.js + UI + SVG Graph)"] -->|POST /api/presets/:key/load| R["FastAPI Router (/api/*)"]
    U -->|POST /api/kb/build (TXT or PDF text)| R
    U -->|POST /api/query (question + strategy)| R
    U -->|POST /api/evaluate| R

    R --> S["KnowledgeBaseStore (Thread-Safe RLock)"]
    S --> P["Deterministic Parser (parser.py)"]
    S --> E["SymbolicInferenceEngine (engine.py)"]

    P -->|"FactTriples + ProductionRules + Adj List"| S
    E -->|"Proof Trace + Citations + Lit Nodes/Edges"| R
    R -->|JSON Response| U
```

### Request Lifecycle
1. **Ingestion**: Selecting a preset or uploading a `.pdf`/`.txt` document triggers `/api/presets/{key}/load` or `/api/kb/build`.
2. **Parsing**: Python segments text into sentences, extracts `IF ... THEN ...` rules (`R1..Rn`) and ordered Subject-Predicate-Object triples (`F1..Fn`), builds directed graph adjacency maps, and generates 5 contextual sample questions.
3. **Visualization**: The frontend renders up to 28 nodes in an interactive SVG viewport supporting **Force**, **Hierarchical**, and **Circular** layouts, drag-and-drop nodes, zoom/pan, and a Node Inspector card.
4. **Inference**: Submitting a question calls `/api/query`, running deterministic entity resolution, strategy dispatch, formal proof generation, and graph path illumination (`lit_nodes`, `lit_edges`).
5. **Evaluation**: `/api/evaluate` executes all 9 ground-truth queries against the University Policy preset and returns Accuracy, Precision, Recall, F1-Score, Hallucination Rate, and per-category metrics.

---

## Prerequisites

- **Python**: 3.10 or higher (tested on Python 3.14)
- **pip**: Python package installer
- **Modern Web Browser**: Chrome, Edge, Firefox, or Safari (for ES6 `fetch`, SVG animations, and Tailwind/PDF.js CDNs)
- **No external API keys, databases, or GPUs required.**

---

## Virtual Environment Setup

### Windows (PowerShell)
```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

### macOS / Linux (bash/zsh)
```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

---

## Exact Commands to Run the Project

### 1. Start the FastAPI + Uvicorn Server
Run from the repository root (`symbolic-qa-aid201a/`):
```bash
uvicorn backend.main:app --host 127.0.0.1 --port 8000 --reload
```
Or directly via Python:
```bash
python -m backend.main
```

### 2. Open the Application
- **Web Interface**: [http://127.0.0.1:8000/](http://127.0.0.1:8000/)
- **Interactive Swagger UI**: [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)
- **ReDoc Specification**: [http://127.0.0.1:8000/redoc](http://127.0.0.1:8000/redoc)

### 3. Run Automated Tests
```bash
python -m unittest discover -s tests -v
```

### Optional Environment Configuration
| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | Bind host when running `python -m backend.main` |
| `PORT` | `8000` | Bind port when running `python -m backend.main` |
| `CORS_ORIGINS` | Local dev origins (`localhost` / `127.0.0.1`) | Comma-separated list of allowed CORS origins |

---

## API Endpoint Documentation

| Method | Endpoint | Description | Request Body / Params | Response Summary |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Service status & active KB counts | — | `{ status, service, version, source_name, facts_count, rules_count, entities_count }` |
| `GET` | `/api/presets` | List built-in domain presets | — | Array of `{ key, label, text }` (`university`, `solar`, `corporate`, `course`) |
| `POST` | `/api/presets/{preset_key}/load` | Parse & activate a preset domain | Path: `preset_key` | Full `KBResponse` (`facts`, `rules`, `entities`, `adj`, `graph`, `suggested_questions`) |
| `GET` | `/api/kb` | Fetch active Knowledge Base state | — | Full `KBResponse` snapshot |
| `GET` | `/api/kb/facts` | List or filter fact triples | Query: `?q=<filter>` | Array of matching `FactTriple` objects |
| `GET` | `/api/kb/rules` | List extracted production rules | — | Array of `ProductionRule` objects |
| `POST` | `/api/kb/build` | Parse raw or PDF-extracted text | `{ text, source_name, page_count, normalize_pdf }` | Full `KBResponse` with rebuilt graph & suggestions |
| `POST` | `/api/query` | Execute symbolic inference query | `{ query, strategy }` (`auto`, `forward`, `bfs`, `profile`) | `{ proven, answer, strategy_used, citations, depth, latency_ms, trace, lit_nodes, lit_edges }` |
| `GET` | `/api/evaluate/cases` | Fetch the 9 evaluation test cases | — | Array of `EvalCase` objects |
| `POST` | `/api/evaluate` | Run the 9-query benchmark suite | — | `{ preset_key, metrics, categories, results }` |

### Example Requests

#### Build Knowledge Base (`POST /api/kb/build`)
```json
{
  "text": "AID201A is a Core AI Course.\nCore AI Course requires Data Structures.\nData Structures requires Programming Fundamentals.",
  "source_name": "custom",
  "page_count": 1,
  "normalize_pdf": false
}
```

#### Execute Query (`POST /api/query`)
```json
{
  "query": "What does AID201A require?",
  "strategy": "auto"
}
```

#### Sample Query Response
```json
{
  "proven": true,
  "answer": "AID201A requires: Data Structures, Programming Fundamentals.",
  "strategy_used": "Taxonomic Inheritance + BFS",
  "citations": ["F3", "F4", "F5"],
  "depth": 3,
  "latency_ms": 0.08,
  "trace": [
    { "tag": "PARSE", "msg": "Decomposing query \"What does AID201A require?\" [Mode: AUTO]" },
    { "tag": "INFER", "msg": "Traversing (AID201A, requires*, ?X) with is_a inheritance" },
    { "tag": "F3", "msg": "(AID201A) —[is_a]→ (Core AI Course)" },
    { "tag": "F4", "msg": "(Core AI Course) —[requires]→ (Data Structures)" },
    { "tag": "F5", "msg": "(Data Structures) —[requires]→ (Programming Fundamentals)" }
  ],
  "lit_nodes": ["AID201A", "Core AI Course", "Data Structures", "Programming Fundamentals"],
  "lit_edges": ["F3", "F4", "F5"]
}
```
