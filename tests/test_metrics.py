from datetime import datetime, timedelta, timezone

import pytest

from blunder_atlas.metrics import (analyze, bucket, daypart, expected_score,
                                   session_positions, wilson_ci)
from blunder_atlas.models import Game

T0 = datetime(2026, 1, 1, 20, 0, tzinfo=timezone.utc)  # 12:00 Pacific


def game(result="W", when=T0, **kw):
    kw.setdefault("color", "white")
    return Game(source="test", game_id="", end_time=when,
                result=result, opponent="opp", **kw)


def test_wilson_known_value():
    lo, hi = wilson_ci(50, 100)
    assert lo == pytest.approx(0.4038, abs=0.001)
    assert hi == pytest.approx(0.5962, abs=0.001)


def test_wilson_empty_and_extremes():
    assert wilson_ci(0, 0) == (0.0, 0.0)
    lo, hi = wilson_ci(10, 10)
    assert 0.6 < lo < 1.0 and hi == pytest.approx(1.0, abs=0.01)


def test_bucket_score_with_draws():
    b = bucket("x", [game("W"), game("D"), game("L"), game("W")])
    assert (b.n, b.wins, b.draws, b.losses) == (4, 2, 1, 1)
    assert b.score_pct == pytest.approx(62.5)
    assert b.small_sample is True


def test_session_positions_gap_rule():
    games = [
        game(when=T0),
        game(when=T0 + timedelta(minutes=20)),
        game(when=T0 + timedelta(minutes=50)),
        game(when=T0 + timedelta(hours=5)),  # new session
    ]
    assert [p for _, p in session_positions(games)] == [1, 2, 3, 1]


def test_analyze_hour_color_tilt():
    games = [
        game("W", T0),
        game("L", T0 + timedelta(minutes=15)),
        game("L", T0 + timedelta(minutes=30)),
        game("W", T0 + timedelta(hours=6), color="black"),
    ]
    s = analyze(games)
    assert s["games"] == 4
    hours = {b["label"]: b for b in s["sections"]["by_hour"]}
    assert hours["12:00"]["n"] == 3  # 20:00 UTC = 12:00 PST
    colors = {b["label"]: b for b in s["sections"]["by_color"]}
    assert colors["black"]["score_pct"] == 100.0
    tilt = {b["label"]: b for b in s["sections"]["after_previous"]}
    # game2 after W (L), game3 after L (L); game4 starts a new session
    assert tilt["after a W"]["n"] == 1
    assert tilt["after a L"]["n"] == 1
    assert tilt["after a L"]["score_pct"] == 0.0


def test_opening_min_sample_filter():
    games = [game(opening="London System") for _ in range(25)]
    games += [game(opening="Rare Gambit") for _ in range(3)]
    s = analyze(games, min_opening=20)
    labels = [b["label"] for b in s["sections"]["by_opening"]]
    assert labels == ["London System"]


def test_expected_score_and_residual():
    assert expected_score(1500, 1500) == pytest.approx(0.5)
    assert expected_score(1900, 1500) == pytest.approx(0.909, abs=0.001)
    # Beat a much stronger opponent: residual well above expectation.
    b = bucket("x", [game("W", player_rating=1500, opponent_rating=1900)])
    assert b.expected_pct == pytest.approx(9.1, abs=0.1)
    assert b.residual_pp == pytest.approx(90.9, abs=0.1)
    # No ratings -> no expectation claimed.
    assert bucket("y", [game("W")]).expected_pct is None


def test_daypart_boundaries():
    assert daypart(15) == "15:00-19:00"
    assert daypart(23) == daypart(1) == "23:00-02:00"
    assert daypart(2) == daypart(5) == "02:00-06:00"
