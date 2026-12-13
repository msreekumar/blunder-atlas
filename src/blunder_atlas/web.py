"""Local-first web app: enter a Chess.com username, see the report.

Optional dependency — install with ``pip install "blunder-atlas[web]"``
and run ``blunder-atlas serve``. The core CLI works without FastAPI.

No auth by design: this is meant to run on your own machine. Do not
expose it publicly without rate limiting — every analysis can trigger
serial requests to the Chess.com public API, and upstream courtesy
(and their rate limits) apply.
"""
from __future__ import annotations

import re
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import requests
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .chesscom import fetch_games
from .metrics import analyze

STATIC_DIR = Path(__file__).parent / "static"
_USERNAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{2,24}$")
_ALLOWED_MONTHS = {3, 6, 12, 24}


def _error(status: int, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": message})


def create_app(cache_dir: str | Path = "data/cache") -> FastAPI:
    app = FastAPI(title="Blunder Atlas", version=__version__)
    app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC_DIR / "index.html")

    @app.post("/api/analyze")
    async def analyze_user(request: Request) -> JSONResponse:
        try:
            payload = await request.json()
        except Exception:
            return _error(422, "Request body must be JSON.")
        if not isinstance(payload, dict):
            return _error(422, "Request body must be a JSON object.")

        username = str(payload.get("username") or "").strip()
        if not _USERNAME_RE.match(username):
            return _error(
                422,
                "Enter a valid Chess.com username "
                "(3–25 letters, digits, underscores or hyphens).",
            )
        months = payload.get("months", 12)
        if months is not None and months not in _ALLOWED_MONTHS:
            return _error(422, "Months must be one of 3, 6, 12, 24, or null (all).")
        tz_name = str(payload.get("tz") or "America/Los_Angeles")
        try:
            ZoneInfo(tz_name)
        except (ZoneInfoNotFoundError, ValueError):
            return _error(
                422,
                f"Unknown timezone: {tz_name!r}. On Windows this usually "
                "means the tzdata package is missing: pip install tzdata",
            )

        try:
            games, skipped = fetch_games(
                username, months=months, cache_dir=cache_dir
            )
        except requests.HTTPError as exc:
            status = exc.response.status_code if exc.response is not None else None
            if status == 404:
                return _error(404, f"No Chess.com player named {username!r} found.")
            return _error(502, "Chess.com API request failed. Try again shortly.")
        except (requests.RequestException, RuntimeError):
            return _error(
                502,
                "Could not reach the Chess.com API (or it rate-limited us). "
                "Wait a minute and retry.",
            )
        if not games:
            return _error(
                404,
                f"No finished games found for {username!r} in that period.",
            )
        summary = analyze(games, tz_name=tz_name)
        summary["player"] = username
        summary["months"] = months
        summary["skipped_count"] = len(skipped)
        return JSONResponse(content=summary)

    return app


app = create_app()
