"""Lichess public-API ingest.

Public, read-only API only: no sign-in, no token, no scraping.
``GET https://lichess.org/api/games/user/{username}`` streams NDJSON
(one JSON game per line). Requests are serial, carry a descriptive
User-Agent, are cached locally (data/cache, gitignored), and back off
on HTTP 429 as Lichess asks (wait about a minute).
"""
from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import requests

from .models import Game

API_BASE = "https://lichess.org/api"
USER_AGENT = (
    "blunder-atlas/0.6 (personal chess analysis; "
    "contact via GitHub msreekumar)"
)

# Lichess "speed" values already match our time-class vocabulary;
# correspondence is the daily equivalent.
_SPEED_TO_TIME_CLASS = {
    "ultraBullet": "bullet",
    "bullet": "bullet",
    "blitz": "blitz",
    "rapid": "rapid",
    "classical": "classical",
    "correspondence": "daily",
}

_DRAW_STATUSES = {"draw", "stalemate", "insufficientMaterialClaim"}


def _params(
    max_games: int | None,
    perf_types: Iterable[str] | None,
    since: datetime | None,
    until: datetime | None,
    rated: bool | None,
) -> dict[str, Any]:
    params: dict[str, Any] = {
        "clocks": "true",
        "evals": "false",
        "opening": "true",
        "pgnInJson": "true",
        "accuracy": "true",
    }
    if max_games is not None:
        params["max"] = max_games
    if perf_types:
        params["perfType"] = ",".join(perf_types)
    if since is not None:
        params["since"] = int(since.timestamp() * 1000)
    if until is not None:
        params["until"] = int(until.timestamp() * 1000)
    if rated is not None:
        params["rated"] = "true" if rated else "false"
    return params


def _fetch_ndjson(url: str, params: dict, session: requests.Session) -> str:
    """One serial request; 429/5xx backoff, then give up loudly."""
    for attempt in range(4):
        try:
            resp = session.get(
                url,
                params=params,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "application/x-ndjson",
                },
                timeout=120,
                stream=True,
            )
        except requests.ConnectionError:
            if attempt == 3:
                raise
            time.sleep(3 * (attempt + 1))
            continue
        if resp.status_code == 429:
            if attempt == 3:
                raise RuntimeError(
                    "Lichess API rate-limited (429) after retries. "
                    "Wait a minute and re-run; cached imports are kept."
                )
            retry_after = resp.headers.get("Retry-After")
            try:
                wait = float(retry_after) if retry_after else 60.0
            except ValueError:
                wait = 60.0
            time.sleep(min(wait, 65.0))
            continue
        if resp.status_code >= 500 and attempt < 2:
            time.sleep(2 * (attempt + 1))
            continue
        resp.raise_for_status()
        lines = []
        for line in resp.iter_lines(decode_unicode=True):
            if line:
                lines.append(line if isinstance(line, str)
                             else line.decode("utf-8"))
        return "\n".join(lines)
    raise RuntimeError(f"Lichess API failed for {url}")


def fetch_games(
    username: str,
    max_games: int | None = None,
    perf_types: Iterable[str] | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    rated: bool | None = None,
    cache_dir: str | Path = "data/cache",
    refresh: bool = False,
    session: requests.Session | None = None,
) -> tuple[list[Game], list[str]]:
    """Fetch a player's public Lichess games (newest first from the API;
    returned sorted oldest-first like the Chess.com ingest)."""
    session = session or requests.Session()
    user = username.lower()
    params = _params(max_games, perf_types, since, until, rated)
    key = hashlib.sha1(
        json.dumps(params, sort_keys=True).encode()).hexdigest()[:12]
    cache_path = Path(cache_dir) / "lichess" / user / f"games-{key}.ndjson"
    if cache_path.exists() and not refresh:
        text = cache_path.read_text(encoding="utf-8")
    else:
        text = _fetch_ndjson(
            f"{API_BASE}/games/user/{user}", params, session)
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(text, encoding="utf-8")
    games: list[Game] = []
    skipped: list[str] = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            raw = json.loads(line)
        except ValueError:
            skipped.append("unparseable NDJSON line skipped")
            continue
        game, reason = normalize_game(raw, username)
        if game is not None:
            games.append(game)
        elif reason:
            skipped.append(reason)
    games.sort(key=lambda g: g.end_time or datetime.min.replace(
        tzinfo=timezone.utc))
    return games, skipped


def _player_name(side: dict) -> str:
    user = side.get("user") or {}
    return str(user.get("name") or user.get("id") or "")


def normalize_game(raw: dict, username: str) -> tuple[Game | None, str | None]:
    players = raw.get("players") or {}
    white, black = players.get("white") or {}, players.get("black") or {}
    target = username.casefold()
    if _player_name(white).casefold() == target:
        color, me, opp = "white", white, black
    elif _player_name(black).casefold() == target:
        color, me, opp = "black", black, white
    else:
        return None, f"player {username!r} not in game {raw.get('id', '?')}"
    variant = raw.get("variant") or "standard"
    if variant != "standard":
        return None, f"variant {variant!r} skipped ({raw.get('id', '?')})"

    status = str(raw.get("status") or "")
    winner = raw.get("winner")
    if winner == color:
        result = "W"
    elif winner in ("white", "black"):
        result = "L"
    elif status in _DRAW_STATUSES or (status and not winner):
        result = "D"
    else:
        return None, f"no result in game {raw.get('id', '?')} (status {status!r})"
    termination = status.lower() or None

    end_ms = raw.get("lastMoveAt") or raw.get("createdAt")
    end_time = (datetime.fromtimestamp(end_ms / 1000, tz=timezone.utc)
                if end_ms else None)
    clock = raw.get("clock") or {}
    time_control = None
    if clock.get("initial") is not None:
        time_control = f"{clock['initial']}+{clock.get('increment', 0)}"
    opening = raw.get("opening") or {}
    moves_text = raw.get("moves") or ""
    plies = len(moves_text.split()) if moves_text else None
    return (
        Game(
            source="lichess",
            game_id=(f"https://lichess.org/{raw['id']}"
                     if raw.get("id") else ""),
            end_time=end_time,
            color=color,
            result=result,
            opponent=_player_name(opp),
            player_rating=me.get("rating"),
            opponent_rating=opp.get("rating"),
            time_class=_SPEED_TO_TIME_CLASS.get(raw.get("speed") or "",
                                                raw.get("speed")),
            time_control=time_control,
            opening=opening.get("name"),
            eco=opening.get("eco"),
            termination=termination,
            move_count=(plies + 1) // 2 if plies else None,
            player_accuracy=(me.get("analysis") or {}).get("accuracy"),
            opponent_accuracy=(opp.get("analysis") or {}).get("accuracy"),
            pgn=raw.get("pgn"),
        ),
        None,
    )
