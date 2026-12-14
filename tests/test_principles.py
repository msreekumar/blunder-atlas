"""Smirnov-inspired thinking principles: library + deterministic
mapping from diagnosis numbers. Paraphrased habits only; every
selection cites its triggering number; no data -> no selection."""
from datetime import date

from blunder_atlas.coach import (coach_summary, render_coach_html,
                                 summary_text)
from blunder_atlas.drills import make_drill
from blunder_atlas.plan import generate_plan
from blunder_atlas.principles import (PRINCIPLES, principle_for_drill,
                                      select_principles)
from test_space import _engine, _layer0


def _ids(result):
    chosen = ([result["primary"]] if result["primary"] else []) \
        + result["supporting"]
    return [item["id"] for item in chosen]


def test_library_shape_and_attribution():
    assert 6 <= len(PRINCIPLES) <= 8
    ids = {p["id"] for p in PRINCIPLES}
    assert ids == {
        "opponent_threat_check", "candidate_moves",
        "improve_worst_piece", "prophylaxis", "simplify_when_ahead",
        "fight_back", "king_safety_first", "forward_pressure"}
    for p in PRINCIPLES:
        assert p["name"] and p["question"].endswith("?")
        assert p["explanation"] and p["tags"]
    result = select_principles(_engine())
    assert "Smirnov" in result["attribution"]
    assert "paraphrased" in result["attribution"]


def test_allowed_hanging_is_primary_with_number():
    result = select_principles(_engine(), _layer0())
    primary = result["primary"]
    assert primary["id"] == "opponent_threat_check"
    assert primary["role"] == "primary"
    assert "1.04 per 100 moves" in primary["why"]
    assert "131 times" in primary["why"]
    assert "12,576 moves" in primary["why"]
    # Conversion leak, then middlegame leak, fill supporting slots.
    assert _ids(result) == ["opponent_threat_check",
                            "simplify_when_ahead",
                            "improve_worst_piece"]
    assert "65.5 points per 100" in result["supporting"][0]["why"]
    assert "6.7 big slips per 100" in result["supporting"][1]["why"]


def test_conversion_leak_alone_selects_simplify():
    engine = {"conversion": {"games": 223, "score_pct": 65.5},
              "save": {"games": 220, "score_pct": 34.8}}
    result = select_principles(engine)
    assert result["primary"]["id"] == "simplify_when_ahead"
    assert "223 games" in result["primary"]["why"]
    # Fighting back is a strength: supporting, never outranks a leak.
    assert _ids(result)[1] == "fight_back"
    assert "34.8 points per 100" in result["supporting"][0]["why"]


def test_middlegame_leak_selects_worst_piece_and_prophylaxis():
    engine = {"sections": {
        "overall": [{"label": "all moves", "moves": 12576,
                     "acpl": 54.0, "blunders_per_100": 4.1}],
        "by_phase": [{"label": "middlegame", "moves": 5977,
                      "acpl": 75.9, "blunders_per_100": 6.7},
                     {"label": "opening", "moves": 2995,
                      "acpl": 26.0, "blunders_per_100": 1.2}]}}
    result = select_principles(engine)
    assert _ids(result) == ["improve_worst_piece", "prophylaxis"]
    assert "5,977 middlegame moves" in result["primary"]["why"]


def test_king_motif_and_forward_pressure_gates():
    king = {"player_moves": 10000, "motifs": {
        "total_player_moves": 10000,
        "allowed": [{"motif": "back_rank_mate", "tagged": 40,
                     "per_100_moves": 0.40}],
        "missed": []}}
    assert select_principles(king)["primary"]["id"] == \
        "king_safety_first"
    # Missed attacking chances that outrun allowed ones: forward
    # pressure may support; when allowed dominates, it must not.
    attacking = {"player_moves": 10000, "motifs": {
        "total_player_moves": 10000,
        "allowed": [{"motif": "pin", "tagged": 20,
                     "per_100_moves": 0.20}],
        "missed": [{"motif": "hanging_piece", "tagged": 60,
                    "per_100_moves": 0.60},
                   {"motif": "fork", "tagged": 40,
                    "per_100_moves": 0.40}]}}
    assert "forward_pressure" in _ids(select_principles(attacking))
    attacking["motifs"]["allowed"] = [
        {"motif": "hanging_piece", "tagged": 104,
         "per_100_moves": 1.04}]
    assert "forward_pressure" not in _ids(select_principles(attacking))


def test_empty_and_thin_data_is_graceful_no_invented_numbers():
    for engine in (None, {}, {"conversion": {"games": 5,
                                             "score_pct": 40.0}},
                   {"motifs": {"allowed": [], "missed": []}}):
        result = select_principles(engine, _layer0())
        assert result["primary"] is None
        assert result["supporting"] == []
        assert result["note"]
        assert not any(ch.isdigit() for ch in result["note"])


def test_coach_summary_and_plan_include_principles():
    plan = generate_plan(_layer0(), _engine(), today=date(2026, 12, 14))
    assert plan["principles"]["primary"]["id"] == \
        "opponent_threat_check"
    assert plan["pre_move_checklist"][0] == \
        plan["principles"]["primary"]["question"]
    summary = coach_summary(_layer0(), _engine(), plan)
    assert summary["principles"]["primary"]["id"] == \
        "opponent_threat_check"
    text = summary_text(summary)
    assert "Principle (primary) — Ask what your opponent wants" in text
    assert "1.04 per 100 moves" in text
    page = render_coach_html(summary)
    assert "Thinking principles for your game" in page
    assert "Start here: Ask what your opponent wants" in page
    assert "Also train: When ahead, simplify and squeeze" in page
    assert "Smirnov" in page
    # Without a plan, coach still derives principles from engine data.
    bare = coach_summary(None, _engine())
    assert bare["principles"]["primary"]["id"] == \
        "opponent_threat_check"
    # And with nothing, it says so instead of inventing a focus.
    empty = coach_summary(None, None)
    assert empty["principles"]["primary"] is None
    assert "No engine/motif diagnosis yet" in summary_text(empty)


def test_drill_principle_mapping():
    assert principle_for_drill("hanging_piece", "allowed")["id"] == \
        "opponent_threat_check"
    assert principle_for_drill("back_rank_mate", "allowed")["id"] == \
        "king_safety_first"
    assert principle_for_drill("fork", "missed")["id"] == \
        "candidate_moves"
    candidate = {
        "primary_direction": "allowed", "primary_motif": "fork",
        "fen_before": "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/"
                      "RNBQKBNR b KQkq - 0 1",
        "color": "black", "best_san": "e5", "played_san": "a6",
        "opp_best_san": "Qh5", "win_loss_pp": 25.0,
    }
    drill = make_drill(candidate)
    assert drill["principle"]["id"] == "opponent_threat_check"
    assert drill["principle"]["question"]
