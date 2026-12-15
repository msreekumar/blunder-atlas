"""Warrior archetype rules on synthetic profiles.

The same signal fixtures run through the JS mirror in
tests/js/metrics.test.mjs; both must name the same archetypes with
the same axis scores (parity).
"""
from datetime import datetime, timedelta, timezone

from blunder_atlas.archetype import (archetype_for_games,
                                     compute_archetype, compute_axes,
                                     render_archetype_html, share_text,
                                     signals_from_games,
                                     signals_from_summary)
from blunder_atlas.models import Game


def _signals(**over):
    base = {
        "games": 1000, "wins": 500, "draws": 50, "losses": 450,
        "score_pct": 52.5, "residual_pp": 0.0,
        "accuracy": 75.0, "accuracy_games": 500,
        "mate_wins": 100, "mate_win_share": 20.0,
        "mate_losses": 200, "mate_loss_share": 44.4,
        "resign_losses": 100, "resign_loss_share": 22.2,
        "draw_rate": 5.0,
        "after_loss_score": 52.5, "after_loss_games": 400,
        "after_loss_delta": 0.0,
        "night_games": 100, "timed_games": 1000, "night_share": 10.0,
        "best_daypart": "15:00-19:00", "best_daypart_residual": 2.0,
        "best_daypart_games": 200,
        "avg_moves": 39.0, "move_games": 1000,
        "short_wins": 100, "short_win_share": 20.0,
        "long_games": 400, "long_game_share": 40.0,
        "distinct_openings": 100, "named_opening_games": 1000,
        "top_opening_share": 10.0, "effective_openings": 20.0,
        "gambit_games": 50, "gambit_share": 5.0,
        "fun_games": 1000, "queen_out_by_10_pct": 30.0,
        "queen_avg_first_move": 12.0, "queen_survival_pct": 50.0,
        "first_capture_avg_move": 6.5, "first_capture_player_pct": 50.0,
        "first_capture_games": 990, "promotions": 50,
        "promotions_per_100": 5.0, "king_avg_moves_in_wins": 3.0,
        "conversion_pct": None, "conversion_games": 0,
        "save_pct": None, "save_games": 0, "engine_enriched": False,
    }
    base.update(over)
    return base


ATTACKER = _signals(
    mate_wins=200, mate_win_share=40.0, queen_out_by_10_pct=65.0,
    queen_avg_first_move=7.0, queen_survival_pct=35.0,
    short_wins=225, short_win_share=45.0,
    first_capture_player_pct=62.0, first_capture_avg_move=4.5,
    avg_moves=28.0, long_games=150, long_game_share=15.0,
    draws=20, draw_rate=2.0, accuracy=70.0)
FORTRESS = _signals(
    mate_wins=50, mate_win_share=10.0, queen_out_by_10_pct=15.0,
    queen_avg_first_move=16.0, queen_survival_pct=75.0,
    short_wins=50, short_win_share=10.0,
    first_capture_player_pct=42.0, first_capture_avg_move=8.0,
    avg_moves=52.0, long_games=650, long_game_share=65.0,
    draws=180, draw_rate=18.0, accuracy=78.0,
    resign_losses=45, resign_loss_share=10.0,
    mate_losses=135, mate_loss_share=30.0, after_loss_delta=2.0,
    after_loss_score=54.5)
SURGEON = _signals(
    accuracy=90.0, residual_pp=4.0, conversion_pct=80.0,
    conversion_games=200, save_pct=35.0, save_games=200,
    engine_enriched=True, avg_moves=42.0)
NIGHT_OWL = _signals(
    night_games=850, night_share=85.0,
    resign_losses=68, resign_loss_share=15.1,
    mate_losses=285, mate_loss_share=63.3, after_loss_delta=-0.2,
    after_loss_score=52.3)


def test_attacker_fortress_surgeon_named():
    assert compute_archetype(ATTACKER)["primary"]["id"] == \
        "relentless_attacker"
    assert compute_archetype(FORTRESS)["primary"]["id"] == "fortress"
    surgeon = compute_archetype(SURGEON)
    assert surgeon["primary"]["id"] == "surgeon"
    assert surgeon["engine_enriched"] is True
    assert "engine" in surgeon["basis"]


def test_night_owl_with_comeback_streak():
    a = compute_archetype(NIGHT_OWL)
    assert a["primary"]["id"] == "night_owl_warrior"
    assert a["secondary"]["id"] == "comeback_artist"
    assert "85.0% of your timed games" in a["primary"]["description"]


def test_axis_bounds_and_evidence():
    for fixture in (ATTACKER, FORTRESS, SURGEON, NIGHT_OWL, _signals()):
        axes = compute_axes(fixture)
        assert set(axes) == {"aggression", "resilience", "precision",
                             "patience", "chaos"}
        for axis in axes.values():
            assert 0 <= axis["score"] <= 100
            assert axis["evidence"]  # every axis cites numbers
            assert all(0 <= c["score"] <= 100
                       for c in axis["components"])


def test_small_sample_still_forming_and_provisional():
    small = compute_archetype(_signals(games=20, wins=10, draws=1,
                                       losses=9))
    assert small["primary"]["id"] == "warrior_in_formation"
    assert small["confidence"] == "forming"
    assert small["secondary"] is None
    provisional = compute_archetype(_signals(games=50))
    assert provisional["confidence"] == "provisional"
    assert compute_archetype(_signals())["confidence"] == "established"


def test_missing_signals_drop_components_not_guess():
    sparse = _signals(fun_games=0, queen_out_by_10_pct=None,
                      queen_avg_first_move=None,
                      queen_survival_pct=None,
                      first_capture_avg_move=None,
                      first_capture_player_pct=None,
                      first_capture_games=0, promotions_per_100=None,
                      avg_moves=None, move_games=0,
                      short_win_share=None, long_game_share=None,
                      distinct_openings=None, named_opening_games=0,
                      effective_openings=None, gambit_share=None,
                      accuracy=None, accuracy_games=0)
    axes = compute_axes(sparse)
    # Chaos has no live components left; aggression keeps mate wins.
    assert axes["chaos"]["score"] is None
    assert axes["aggression"]["score"] is not None
    assert [c["id"] for c in axes["aggression"]["components"]] == \
        ["mate_wins"]


def test_share_text_compare_hook_and_piece_lines():
    a = compute_archetype(NIGHT_OWL)
    fun = {"cards": [{"headline": "Your rook is your favorite piece"},
                     {"headline": "Your queen comes to the rescue"}]}
    text = share_text(a, fun, "Hero")
    assert "The Night-Owl Warrior (with a streak of " \
           "The Comeback Artist)" in text
    assert "Aggression" in text and "Resilience" in text
    assert "♜ Your rook is your favorite piece" in text
    assert "Compare yours" in text
    assert "?vs=Hero" in text


def test_signals_from_games_counts():
    start = datetime(2026, 1, 1, 20, tzinfo=timezone.utc)  # noon PT
    games = []
    for i in range(100):
        result = "W" if i < 50 else "D" if i < 55 else "L"
        games.append(Game(
            source="chesscom", game_id=f"g{i}",
            end_time=start + timedelta(hours=i), color="white",
            result=result, opponent="Opp", player_rating=1700,
            opponent_rating=1700, time_class="rapid",
            opening="Kings Gambit" if i % 10 == 0 else f"Opening {i % 7}",
            termination="checkmated" if i % 4 == 0 else "resigned",
            move_count=20 if i % 5 == 0 else 45,
            player_accuracy=80.0))
    signals = signals_from_games(games)
    assert signals["games"] == 100
    assert signals["short_wins"] == 10  # every 5th of 50 wins
    assert signals["long_game_share"] == 80.0
    assert signals["gambit_games"] == 10
    assert signals["distinct_openings"] == 8
    a = archetype_for_games(games)
    assert a["confidence"] == "established"
    assert a["primary"]["description"]


def test_summary_fallback_and_render_html():
    summary = {"games": 1000, "mean_player_accuracy": 76.0,
               "accuracy_games": 500,
               "sections": {
                   "overall": [{"n": 1000, "wins": 500, "draws": 50,
                                "losses": 450, "score_pct": 52.5,
                                "residual_pp": 1.0}],
                   "by_termination": [
                       {"label": "checkmated", "wins": 150,
                        "losses": 250},
                       {"label": "resigned", "wins": 350,
                        "losses": 100}],
                   "after_previous": [{"label": "after a L", "n": 400,
                                       "score_pct": 52.0}],
                   "by_daypart_vs_expected": [
                       {"label": "23:00-02:00", "n": 600,
                        "residual_pp": 1.0},
                       {"label": "15:00-19:00", "n": 400,
                        "residual_pp": 3.0}]}}
    signals = signals_from_summary(summary)
    assert signals["night_share"] == 60.0
    assert signals["avg_moves"] is None  # needs raw games, not guessed
    a = compute_archetype(signals)
    page = render_archetype_html(a, None, "Hero")
    assert "warrior personality" in page
    assert "?vs=Hero" in page
    assert render_archetype_html(None) == ""
