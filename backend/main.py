"""FastAPI application entrypoint for SYMBOLIC.QA.

Configures CORS middleware, registers symbolic inference API routes, serves
static frontend assets, and launches Uvicorn when executed directly.
"""

import os
from pathlib import Path
from typing import List

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

from .routes import router as api_router

BASE_DIR: Path = Path(__file__).resolve().parent.parent
FRONTEND_DIR: Path = BASE_DIR / "frontend"


def _get_cors_origins() -> List[str]:
    """Resolve allowed CORS origins from `CORS_ORIGINS` or local defaults."""
    raw = os.getenv("CORS_ORIGINS", "").strip()
    if raw:
        return [origin.strip() for origin in raw.split(",") if origin.strip()]
    return [
        "http://127.0.0.1:8000",
        "http://localhost:8000",
        "http://127.0.0.1:5500",
        "http://localhost:5500",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:3000",
        "http://localhost:3000",
        "null",
    ]


def create_app() -> FastAPI:
    """Construct and configure the FastAPI application instance.

    Returns:
        Configured `FastAPI` app with CORS, API router, and static frontend mounting.
    """
    app = FastAPI(
        title="SYMBOLIC.QA API",
        description=(
            "Pure Symbolic AI Document Question Answering backend (AID201A). "
            "Zero NLP, zero ML, zero RAG — deterministic regex parsing, "
            "directed knowledge graph traversal, and Modus Ponens chaining."
        ),
        version="1.0.0",
    )

    # Allow local static servers and configurable frontend origins cleanly.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_get_cors_origins(),
        allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(api_router)

    if FRONTEND_DIR.exists():
        app.mount(
            "/static",
            StaticFiles(directory=str(FRONTEND_DIR)),
            name="frontend-static",
        )

        @app.get("/", include_in_schema=False)
        def serve_index() -> FileResponse:
            """Serve the single-page monochrome Swiss frontend."""
            return FileResponse(FRONTEND_DIR / "index.html")

        @app.get("/app.js", include_in_schema=False)
        def serve_app_js() -> FileResponse:
            """Serve the frontend script at root for relative script resolution."""
            return FileResponse(FRONTEND_DIR / "app.js", media_type="application/javascript")

        @app.get("/graph3d.js", include_in_schema=False)
        def serve_graph3d_js() -> FileResponse:
            """Serve the Three.js 3D graph & boot preloader module at root."""
            return FileResponse(FRONTEND_DIR / "graph3d.js", media_type="application/javascript")

    return app


app = create_app()


if __name__ == "__main__":
    port = int(os.getenv("PORT", "8000"))
    host = os.getenv("HOST", "127.0.0.1")
    uvicorn.run("backend.main:app", host=host, port=port, reload=False)
