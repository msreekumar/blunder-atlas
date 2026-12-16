"""Layer-0 metrics: every bucket carries n and a Wilson 95% CI.

Score% treats win=1, draw=0.5. The Wilson interval is computed on the
score proportion (points / games); with draws this is an approximation,
documented as such — it is still far more honest than a bare percentage.
Buckets below `small_sample` are flagged, never headlined.
"""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import timezone
from zoneinfo import ZoneInfo

from .models import Game, is_placeholder_opening

Z95 = 1.959964
SMALL_SAMPLE = 30
SESSION_GAP_SECONDS = 60 * 60


def wilson_ci(points: float, n: int, z: float = Z95) -> tuple[float, float]:
    if n == 0:
        return (0.0, 0.0)
    p = points / n
    denom = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denom
    margin = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denom
    return (max(0.0, centre - margin), min(1.0, centre + margin))


@dataclass
class Bucket:
    label: str
    n: int
    wins: int
    draws: int
    losses: int
    score_pct: float  # 0-100
    ci_low: float  # 0-100
    ci_high: float  # 0-100
    small_sample: bool
    expected_pct: float | None = None  # Elo-expected score, rated games only
    residual_pp: float | None = None  # actual - expected, percentage points

    def to_dict(self) -> dict:
        return asdict(self)


def expected_score(player_rating: int, opponent_rating: int) -> float:
    """Standard Elo expectation for the tracked player (0-1)."""
    return 1.0 / (1.0 + 10 ** (-(player_rating - opponent_rating) / 400))


def bucket(label: str, games: list[Game], small_sample: int = SMALL_SAMPLE) -> Bucket:
    n = len(games)
    wins = sum(g.result == "W" for g in games)
    draws = sum(g.result == "D" for g in games)
    points = sum(g.score for g in games)
    lo, hi = wilson_ci(points, n)
    rated = [g for g in games
             if g.player_rating is not None and g.opponent_rating is not None]
    expected_pct = residual_pp = None
    if rated:
        expected = sum(expected_score(g.player_rating, g.opponent_rating)
                       for g in rated) / len(rated)
        actual = sum(g.score for g in rated) / len(rated)
        expected_pct = round(100 * expected, 1)
        residual_pp = round(100 * (actual - expected), 1)
    return Bucket(
        label=label, n=n, wins=wins, draws=draws, losses=n - wins - draws,
        score_pct=round(100 * points / n, 1) if n else 0.0,
        ci_low=round(100 * lo, 1), ci_high=round(100 * hi, 1),
        small_sample=n < small_sample,
        expected_pct=expected_pct, residual_pp=residual_pp,
    )


def group_by(games, key_fn, order=None, min_n=0, small_sample=SMALL_SAMPLE):
    groups: dict[str, list[Game]] = defaultdict(list)
    for g in games:
        key = key_fn(g)
        if key is not None:
            groups[str(key)].append(g)
    labels = order if order is not None else sorted(
        groups, key=lambda k: -len(groups[k])
    )
    return [
        bucket(k, groups[k], small_sample)
        for k in labels
        if k in groups and len(groups[k]) >= min_n
    ]


def _sorted_timed(games: list[Game]) -> list[Game]:
    return sorted(
        (g for g in games if g.end_time is not None),
        key=lambda g: g.end_time,
    )


def session_positions(games: list[Game]) -> list[tuple[Game, int]]:
    """(game, position-in-session); new session after a >60 min gap.

    Uses game end times (what the APIs give us), so this is an
    approximation of sitting boundaries, documented in the report.
    """
    out: list[tuple[Game, int]] = []
    prev = None
    pos = 0
    for g in _sorted_timed(games):
        if prev is None or (g.end_time - prev).total_seconds() > SESSION_GAP_SECONDS:
            pos = 1
        else:
            pos += 1
        out.append((g, pos))
        prev = g.end_time
    return out


def rating_band(g: Game) -> str | None:
    if g.player_rating is None or g.opponent_rating is None:
        return None
    diff = g.opponent_rating - g.player_rating
    if diff <= -200:
        return "opp 200+ lower"
    if diff <= -100:
        return "opp 100-199 lower"
    if diff < 100:
        return "opp within 100"
    if diff < 200:
        return "opp 100-199 higher"
    return "opp 200+ higher"


DAYPARTS = ["06:00-15:00", "15:00-19:00", "19:00-23:00",
            "23:00-02:00", "02:00-06:00"]


def daypart(hour: int) -> str:
    if 6 <= hour < 15:
        return "06:00-15:00"
    if 15 <= hour < 19:
        return "15:00-19:00"
    if 19 <= hour < 23:
        return "19:00-23:00"
    if hour >= 23 or hour < 2:
        return "23:00-02:00"
    return "02:00-06:00"


def analyze(
    games: list[Game],
    tz_name: str = "America/Los_Angeles",
    min_opening: int = 20,
) -> dict:
    tz = ZoneInfo(tz_name)
    timed = [g for g in games if g.end_time is not None]

    def local(g: Game):
        return g.end_time.astimezone(tz)

    sessions = session_positions(games)
    tilt_groups: dict[str, list[Game]] = defaultdict(list)
    for (prev_g, prev_pos), (g, pos) in zip(sessions, sessions[1:]):
        if pos > 1:  # previous game in the same session only
            tilt_groups[f"after a {prev_g.result}"].append(g)

    sections = {
        "overall": [bucket("all games", games)],
        "by_hour": group_by(
            timed, lambda g: f"{local(g).hour:02d}:00",
            order=[f"{h:02d}:00" for h in range(24)],
        ),
        "by_daypart_vs_expected": group_by(
            timed, lambda g: daypart(local(g).hour), order=DAYPARTS),
        "by_daypart_time_class": group_by(
            timed,
            lambda g: (f"{g.time_class} · {daypart(local(g).hour)}"
                       if g.time_class else None),
            order=[f"{tc} · {dp}" for tc in ("rapid", "blitz", "bullet")
                   for dp in DAYPARTS],
            min_n=50,
        ),
        "by_weekday": group_by(
            timed, lambda g: local(g).strftime("%a"),
            order=["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
        ),
        "by_color": group_by(games, lambda g: g.color, order=["white", "black"]),
        "by_time_class": group_by(games, lambda g: g.time_class),
        "by_opening": group_by(
            games, lambda g: None if is_placeholder_opening(g.opening)
            else g.opening, min_n=min_opening,
            small_sample=min_opening,
        ),
        "by_opponent_rating": group_by(
            games, rating_band,
            order=["opp 200+ lower", "opp 100-199 lower", "opp within 100",
                   "opp 100-199 higher", "opp 200+ higher"],
        ),
        "by_termination": group_by(games, lambda g: g.termination),
        "by_session_position": [
            bucket(label, [g for g, p in sessions if pred(p)])
            for label, pred in [
                ("game 1", lambda p: p == 1), ("game 2", lambda p: p == 2),
                ("game 3", lambda p: p == 3), ("game 4", lambda p: p == 4),
                ("game 5+", lambda p: p >= 5),
            ]
        ],
        "after_previous": [
            bucket(label, tilt_groups[label])
            for label in ["after a W", "after a D", "after a L"]
            if tilt_groups[label]
        ],
    }
    accuracies = [g.player_accuracy for g in games if g.player_accuracy is not None]
    return {
        "timezone": tz_name,
        "games": len(games),
        "games_without_time": len(games) - len(timed),
        "min_opening_sample": min_opening,
        "mean_player_accuracy": (
            round(sum(accuracies) / len(accuracies), 1) if accuracies else None
        ),
        "accuracy_games": len(accuracies),
        "sections": {
            name: [b.to_dict() for b in buckets]
            for name, buckets in sections.items()
        },
    }
