from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class Game:
    """One normalized game, always from the tracked player's perspective."""

    source: str  # "chesscom" | "pgn"
    game_id: str  # url or stable id; may be "" for PGN without one
    end_time: datetime | None  # timezone-aware UTC when known
    color: str  # "white" | "black"
    result: str  # "W" | "D" | "L" for the tracked player
    opponent: str
    player_rating: int | None = None
    opponent_rating: int | None = None
    time_class: str | None = None  # bullet/blitz/rapid/daily/...
    time_control: str | None = None
    opening: str | None = None
    eco: str | None = None
    termination: str | None = None  # how the game ended, normalized
    move_count: int | None = None  # full moves, when derivable
    player_accuracy: float | None = None
    opponent_accuracy: float | None = None
    pgn: str | None = None  # full PGN text when the source provides it

    @property
    def score(self) -> float:
        return {"W": 1.0, "D": 0.5, "L": 0.0}[self.result]


_PLACEHOLDER_OPENING = re.compile(
    r"^(undefined|unknown|none|null|n/?a|other|misc(ellaneous)?|"
    r"unclassified)\b", re.IGNORECASE)


def is_placeholder_opening(name: str | None) -> bool:
    """Placeholder opening names from source APIs (Chess.com literally
    returns "Undefined") are not openings: never name them in coach
    text, repairs, archetype signals or tables (v0.13 audit fix)."""
    return not name or bool(_PLACEHOLDER_OPENING.match(name.strip()))
