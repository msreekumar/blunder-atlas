"""Minimal, honest PGN parsing (headers + move text).

v0.1 does not validate move legality ply-by-ply (that arrives with the
engine layer via python-chess). It validates structure, extracts headers,
counts moves, and reports every skipped game with a reason. It never
guesses a result, a player, or a date.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path

from .models import Game

_HEADER_RE = re.compile(r'^\[(\w+)\s+"(.*)"\]\s*$')
_MOVE_NUM_RE = re.compile(r"(?:^|\s)(\d+)\.(?:\.\.)?\s")
_RESULT_TOKENS = {"1-0", "0-1", "1/2-1/2", "*"}


def parse_pgn_text(text: str) -> list[tuple[dict[str, str], str]]:
    """Split PGN text into (headers, movetext) games."""
    games: list[tuple[dict[str, str], str]] = []
    headers: dict[str, str] = {}
    moves: list[str] = []
    in_moves = False

    def flush() -> None:
        if headers or moves:
            games.append((dict(headers), " ".join(moves).strip()))

    for raw in text.splitlines():
        line = raw.strip()
        m = _HEADER_RE.match(line)
        if m:
            if in_moves:  # a new game's header block starts
                flush()
                headers, moves, in_moves = {}, [], False
            headers[m.group(1)] = m.group(2)
        elif line:
            in_moves = True
            moves.append(line)
    flush()
    return games


def _norm(name: str) -> str:
    return " ".join(name.casefold().split())


def _parse_int(value: str | None) -> int | None:
    try:
        return int(value) if value else None
    except ValueError:
        return None


def _parse_datetime(headers: dict[str, str]) -> datetime | None:
    """UTCDate/UTCTime preferred; Date/Time treated as UTC (documented)."""
    date = headers.get("UTCDate") or headers.get("Date") or ""
    # Date-only headers (typical OTB): midday UTC placeholder so the
    # calendar date survives timezone conversion; hour is not meaningful.
    time = headers.get("UTCTime") or headers.get("Time") or "12:00:00"
    for fmt in ("%Y.%m.%d %H:%M:%S", "%Y.%m.%d %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(f"{date} {time}", fmt).replace(
                tzinfo=timezone.utc
            )
        except ValueError:
            continue
    return None


def move_count(movetext: str) -> int | None:
    nums = [int(n) for n in _MOVE_NUM_RE.findall(movetext)]
    return max(nums) if nums else None


def opening_from_headers(headers: dict[str, str]) -> str | None:
    if headers.get("Opening"):
        return headers["Opening"]
    url = headers.get("ECOUrl", "")
    if "/openings/" in url:
        slug = url.rsplit("/openings/", 1)[1].strip("/")
        # e.g. Caro-Kann-Defense-Advance-Variation-... -> readable name,
        # stopping before move-sequence suffixes like 3.e5
        parts = []
        for part in slug.split("-"):
            if re.match(r"^\d+\.", part):
                break
            parts.append(part)
        if parts:
            return " ".join(parts)
    return None


def games_from_pgn_text(
    text: str, player: str, source: str = "pgn"
) -> tuple[list[Game], list[str]]:
    """Return (games, skip_reasons). Player match is exact, case-insensitive."""
    games: list[Game] = []
    skipped: list[str] = []
    target = _norm(player)
    for i, (h, movetext) in enumerate(parse_pgn_text(text), start=1):
        white, black = h.get("White", ""), h.get("Black", "")
        if _norm(white) == target:
            color, opponent = "white", black
        elif _norm(black) == target:
            color, opponent = "black", white
        else:
            skipped.append(
                f"game {i}: player {player!r} is neither White ({white!r}) "
                f"nor Black ({black!r})"
            )
            continue
        result_token = h.get("Result", "").strip()
        if result_token not in _RESULT_TOKENS or result_token == "*":
            skipped.append(f"game {i}: missing/unfinished Result {result_token!r}")
            continue
        if result_token == "1/2-1/2":
            result = "D"
        elif (result_token == "1-0") == (color == "white"):
            result = "W"
        else:
            result = "L"
        if not movetext:
            skipped.append(f"game {i}: empty movetext")
            continue
        games.append(
            Game(
                source=source,
                game_id=h.get("Site", "") if h.get("Site", "").startswith("http") else "",
                end_time=_parse_datetime(h),
                color=color,
                result=result,
                opponent=opponent,
                player_rating=_parse_int(
                    h.get("WhiteElo" if color == "white" else "BlackElo")
                ),
                opponent_rating=_parse_int(
                    h.get("BlackElo" if color == "white" else "WhiteElo")
                ),
                time_class=None,
                time_control=h.get("TimeControl"),
                opening=opening_from_headers(h),
                eco=h.get("ECO"),
                termination=(h.get("Termination") or "").strip().lower() or None,
                move_count=move_count(movetext),
                pgn="\n".join(
                    [f'[{k} "{v}"]' for k, v in h.items()] + ["", movetext]
                ),
            )
        )
    return games, skipped


def games_from_pgn_file(
    path: str | Path, player: str
) -> tuple[list[Game], list[str]]:
    text = Path(path).read_text(encoding="utf-8", errors="replace")
    return games_from_pgn_text(text, player)
