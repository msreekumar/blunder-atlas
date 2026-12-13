"""Chess.com Published-Data API ingest.

Public, read-only API only: no sign-in, no scraping, no API key.
Requests are serial, carry a descriptive User-Agent, and are cached
locally (data/cache, gitignored) so re-runs don't re-hit the API.
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

from .models import Game
from .pgn import move_count, opening_from_headers, parse_pgn_text

API_BASE = "https://api.chess.com/pub"
USER_AGENT = (
    "blunder-atlas/0.1 (personal chess analysis; "
    "contact via GitHub msreekumar)"
)

_DRAW_CODES = {
    "agreed", "repetition", "stalemate", "insufficient",
    "50move", "timevsinsufficient", "draw",
}


def _get_json(url: str, session: requests.Session) -> Any:
    for attempt in range(4):
        try:
            resp = session.get(
                url, headers={"User-Agent": USER_AGENT}, timeout=30
            )
        except requests.ConnectionError:
            if attempt == 3:
                raise
            time.sleep(3 * (attempt + 1))
            continue
        if resp.status_code == 429:
            raise RuntimeError(
                "Chess.com API rate-limited (429). Wait a minute and re-run; "
                "cached months will not be re-fetched."
            )
        if resp.status_code >= 500 and attempt < 2:
            time.sleep(2 * (attempt + 1))
            continue
        resp.raise_for_status()
        return resp.json()
    raise RuntimeError(f"Chess.com API failed for {url}")


def _cached_json(
    url: str, cache_path: Path, session: requests.Session, refresh: bool
) -> Any:
    if cache_path.exists() and not refresh:
        return json.loads(cache_path.read_text(encoding="utf-8"))
    data = _get_json(url, session)
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(data), encoding="utf-8")
    return data


def fetch_games(
    username: str,
    months: int | None = None,
    cache_dir: str | Path = "data/cache",
    refresh: bool = False,
    session: requests.Session | None = None,
) -> tuple[list[Game], list[str]]:
    """Fetch the most recent `months` monthly archives (all if None)."""
    session = session or requests.Session()
    user = username.lower()
    base = Path(cache_dir) / "chesscom" / user
    archives = _cached_json(
        f"{API_BASE}/player/{user}/games/archives",
        base / "archives.json", session, refresh,
    ).get("archives", [])
    if months is not None:
        archives = archives[-months:]
    games: list[Game] = []
    skipped: list[str] = []
    for url in archives:  # serial, per API etiquette
        year, month = url.rstrip("/").split("/")[-2:]
        payload = _cached_json(
            url, base / f"{year}-{month}.json", session, refresh
        )
        for raw in payload.get("games", []):
            game, reason = normalize_game(raw, username)
            if game is not None:
                games.append(game)
            elif reason:
                skipped.append(f"{year}-{month}: {reason}")
    games.sort(key=lambda g: g.end_time or datetime.min.replace(tzinfo=timezone.utc))
    return games, skipped


def normalize_game(raw: dict, username: str) -> tuple[Game | None, str | None]:
    white, black = raw.get("white", {}), raw.get("black", {})
    target = username.casefold()
    if str(white.get("username", "")).casefold() == target:
        color, me, opp = "white", white, black
    elif str(black.get("username", "")).casefold() == target:
        color, me, opp = "black", black, white
    else:
        return None, f"player {username!r} not in game {raw.get('url', '?')}"
    if raw.get("rules") not in (None, "chess"):
        return None, f"variant {raw.get('rules')!r} skipped ({raw.get('url', '?')})"

    my_code = str(me.get("result", "")).lower()
    opp_code = str(opp.get("result", "")).lower()
    if my_code == "win":
        result, termination = "W", opp_code or None
    elif my_code in _DRAW_CODES:
        result, termination = "D", my_code
    elif my_code:
        result, termination = "L", my_code
    else:
        return None, f"no result code in game {raw.get('url', '?')}"

    headers: dict[str, str] = {}
    moves: int | None = None
    pgn_text = raw.get("pgn") or ""
    if pgn_text:
        parsed = parse_pgn_text(pgn_text)
        if parsed:
            headers, movetext = parsed[0]
            moves = move_count(movetext)
    accuracies = raw.get("accuracies") or {}
    end_time = (
        datetime.fromtimestamp(raw["end_time"], tz=timezone.utc)
        if raw.get("end_time")
        else None
    )
    return (
        Game(
            source="chesscom",
            game_id=raw.get("url") or str(raw.get("uuid", "")),
            end_time=end_time,
            color=color,
            result=result,
            opponent=str(opp.get("username", "")),
            player_rating=me.get("rating"),
            opponent_rating=opp.get("rating"),
            time_class=raw.get("time_class"),
            time_control=raw.get("time_control"),
            opening=opening_from_headers(headers),
            eco=headers.get("ECO"),
            termination=termination,
            move_count=moves,
            player_accuracy=accuracies.get(color),
            opponent_accuracy=accuracies.get(
                "black" if color == "white" else "white"
            ),
            pgn=pgn_text or None,
        ),
        None,
    )
