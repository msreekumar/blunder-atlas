"""Drill generation tests — synthetic candidates, no Stockfish."""
from datetime import date, timedelta

import pytest

from blunder_atlas.drills import (
    check_answer,
    composition,
    due_drills,
    empty_state,
    load_state,
    make_drill,
    normalize_move,
    register_drills,
    render_drills_html,
    save_state,
    select_drills,
    update_srs,
    verify_drills,
)

FEN_W = "4k3/8/8/4q3/8/8/8/4QK2 w - - 0 1"   # Qxe5 wins the queen
FEN_B = "4q1k1/8/8/8/8/8/8/3Q1K2 b - - 0 1"


def candidate(direction="allowed", motif="hanging_piece", game="g1",
              fen=FEN_W, win_loss=50.0, phase="middlegame", **kw):
    c = {
        "game_id": game, "move_number": 20, "color": "white",
        "phase": phase, "opening": "Test Opening",
        "played_san": "Kg1", "best_san": "Qxe5", "best_uci": "e1e5",
        "opp_best_san": "Qxe1+", "opp_played_san": "Qxe1+",
        "win_loss_pp": win_loss, "classification": "blunder",
        "fen_before": fen,
        "missed": [], "allowed": [],
        "missed_primary": "other", "allowed_primary": "other",
        "primary_motif": motif, "primary_direction": direction,
    }
    c[direction] = [{"motif": motif, "evidence": "queen on e5 is hanging",
                     "squares": ["e5"]}]
    c[f"{direction}_primary"] = motif
    c.update(kw)
    return c


def distinct_fen(n):
    # Two white pawns encoding n in base 8 -> distinct position.
    def pawn_row(file):
        row = ["1"] * 8
        row[file] = "P"
        comp, run = "", 0
        for ch in row:
            if ch == "1":
                run += 1
            else:
                comp += (str(run) if run else "") + ch
                run = 0
        return comp + (str(run) if run else "")

    rows = ["4k3", "8", "8", "4q3", "8",
            pawn_row(n % 8), pawn_row((n // 8) % 8), "4QK2"]
    return "/".join(rows) + " w - - 0 1"


def pool(n_per_bucket=6):
    out = []
    buckets = [("allowed", "hanging_piece"), ("allowed", "fork"),
               ("missed", "hanging_piece"), ("missed", "fork"),
               ("allowed", "pin"), ("missed", "pin"),
               ("missed", "missed_mate")]
    n = 0
    for direction, motif in buckets:
        for i in range(n_per_bucket):
            out.append(candidate(
                direction, motif, game=f"{direction}-{motif}-{i}",
                fen=distinct_fen(n), win_loss=20 + i))
            n += 1
    return out


def test_selection_balances_buckets_and_prioritizes_leaks():
    drills = select_drills(pool(), count=20)
    assert len(drills) == 20
    comp = composition(drills)["by_direction_motif"]
    # Every bucket represented; allowed hanging/fork lead.
    assert len(comp) == 7
    assert comp["allowed:hanging_piece"] >= comp["missed:missed_mate"]
    assert comp["allowed:hanging_piece"] + comp["allowed:fork"] >= 6
    allowed = sum(v for k, v in comp.items() if k.startswith("allowed"))
    assert allowed > 20 - allowed  # defensive weighting


def test_selection_dedupes_position_and_game():
    same = [candidate(game="same", win_loss=90 - i) for i in range(5)]
    drills = select_drills(same, count=5)
    assert len(drills) == 1  # identical FEN collapses
    diff_fen_same_game = [
        candidate(game="same", fen=distinct_fen(100 + i),
                  win_loss=90 - i)
        for i in range(5)
    ] + pool(2)
    drills = select_drills(diff_fen_same_game, count=10)
    games = [d["game_id"] for d in drills]
    assert games.count("same") == 1  # per-game cap when alternatives exist


def test_selection_skips_other_and_missing_best():
    cands = [candidate(motif="other", direction="allowed"),
             candidate(best_san=None),
             candidate(game="ok")]
    cands[0]["primary_direction"] = None
    drills = select_drills(cands, count=20)
    assert len(drills) == 1 and drills[0]["game_id"] == "ok"


def test_middlegame_preferred_within_bucket():
    cands = [candidate(game="end", phase="endgame", win_loss=38,
                       fen=distinct_fen(200)),
             candidate(game="mid", phase="middlegame", win_loss=30)]
    drills = select_drills(cands, count=1)
    assert drills[0]["game_id"] == "mid"


def test_direction_prompts():
    allowed = make_drill(candidate("allowed"))
    missed = make_drill(candidate("missed"))
    assert "doesn't allow the tactic" in allowed["prompt"]
    assert "en prise" in allowed["prompt"]
    assert "Find the tactic" in missed["prompt"]


def test_answer_checking_san_uci_variants():
    drill = make_drill(candidate())
    assert check_answer(drill, "Qxe5")
    assert check_answer(drill, "qxe5+")
    assert check_answer(drill, "e1e5")
    assert check_answer(drill, " E1E5 ")
    assert not check_answer(drill, "Kg1")
    assert not check_answer(drill, "")
    castle = make_drill(candidate(best_san="O-O", best_uci="e1g1"))
    assert check_answer(castle, "0-0")
    assert check_answer(castle, "e1g1")
    assert normalize_move("Qxd4#") == "qxd4"


def test_answer_tolerance_with_evaluated_alternatives():
    drill = make_drill(candidate(accepted_moves=[
        {"san": "Qe2", "uci": "e1e2", "win_loss_pp": 3.0},
        {"san": "Kg1", "uci": "f1g1", "win_loss_pp": 40.0},
    ]))
    assert check_answer(drill, "Qe2")          # within 5pp tolerance
    assert check_answer(drill, "e1e2")
    assert not check_answer(drill, "Kg1")      # outside tolerance
    assert not check_answer(drill, "Qe2", tolerance_pp=1.0)


def test_srs_interval_updates():
    state = empty_state()
    today = date(2026, 12, 14)
    e = update_srs(state, "d1", True, today)
    assert e["interval_days"] == 1 and e["due"] == "2026-12-15"
    e = update_srs(state, "d1", True, today)
    assert e["interval_days"] == 3
    e = update_srs(state, "d1", True, today)
    assert e["interval_days"] == round(3 * 2.7)  # ease grew 2.5->2.7
    e = update_srs(state, "d1", False, today)
    assert e["interval_days"] == 1 and e["repetitions"] == 0
    assert e["lapses"] == 1 and e["ease"] == pytest.approx(2.6)
    for _ in range(10):
        e = update_srs(state, "d1", False, today)
    assert e["ease"] == 1.3  # floor


def test_srs_due_and_persistence(tmp_path):
    drills = select_drills(pool(1), count=4)
    today = date(2026, 12, 14)
    state = register_drills(empty_state(), drills, today)
    assert len(due_drills(state, drills, today)) == len(drills)
    update_srs(state, drills[0]["id"], True, today)
    due = due_drills(state, drills, today)
    assert drills[0]["id"] not in {d["id"] for d in due}
    due_tomorrow = due_drills(state, drills, today + timedelta(days=1))
    assert len(due_tomorrow) == len(drills)
    path = tmp_path / "data" / "drills-state.json"
    save_state(path, state)
    assert load_state(path) == state
    assert load_state(tmp_path / "missing.json") == empty_state()


def test_html_contains_board_fen_and_controls():
    drills = select_drills(pool(1), count=3)
    page = render_drills_html(drills, "ManuValsala", empty_state())
    assert drills[0]["fen"] in page
    assert "♔" in page and "board" in page
    assert "Check" in page and "Reveal" in page
    assert "Export state" in page
    assert "personal chess coach" in page
    assert "http://" not in page.replace("https://www.chess.com", "")


def test_verify_drills_legality():
    pytest.importorskip("chess")
    good = make_drill(candidate(played_san="Kg1", opp_best_san="Qxe1+"))
    assert verify_drills([good]) == []
    bad = make_drill(candidate(best_san="Qxh8"))
    problems = verify_drills([bad])
    assert problems and "best" in problems[0]
