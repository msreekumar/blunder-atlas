"""Engine-layer tests with a stub evaluator — no Stockfish in CI."""
from datetime import datetime, timezone

import pytest

chess = pytest.importorskip("chess")

from blunder_atlas.engine import (  # noqa: E402
    EvalCache,
    EvalScore,
    analyze_games,
    classify,
    clock_bucket,
    move_accuracy,
    parse_clock,
    phase_of,
    win_pct,
)
from blunder_atlas.models import Game  # noqa: E402


class StubEvaluator:
    """Deterministic: eval = material balance * 100cp, White perspective.
    Hanging a queen therefore registers as a ~900cp / huge win% loss."""

    name = "Stubfish"

    def evaluate(self, fen):
        board = chess.Board(fen)
        values = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3,
                  chess.ROOK: 5, chess.QUEEN: 9}
        score = sum(
            values[pt] * (len(board.pieces(pt, chess.WHITE))
                          - len(board.pieces(pt, chess.BLACK)))
            for pt in values
        )
        # Hanging-piece penalty: attacked and undefended pieces are
        # expected to be captured, so a queen hang shows up immediately
        # (a real engine sees the recapture; material alone does not).
        for color, sign in ((chess.WHITE, -1), (chess.BLACK, 1)):
            for pt, val in values.items():
                for sq in board.pieces(pt, color):
                    if board.is_attacked_by(not color, sq) and \
                            not board.is_attacked_by(color, sq):
                        score += sign * val / 2
        return EvalScore(cp=int(100 * score))


def make_game(pgn, color="white", result="W", **kw):
    return Game(
        source="pgn", game_id=kw.pop("game_id", "g1"),
        end_time=datetime(2026, 12, 12, 10, 0, tzinfo=timezone.utc),
        color=color, result=result, opponent="Opp",
        time_class="rapid", time_control="600", opening="Test Opening",
        pgn=pgn, **kw,
    )


# Scholar's mate-ish: White wins queen early via Qxf7# is mate; instead use
# a queen hang: 1.e4 e5 2.Qh5 Nc6 3.Qxe5+?? no. Simple: fool's mate for
# Black conversion + a queen blunder line for White.
QUEEN_HANG = """[Event "Test"]
[White "Me"]
[Black "Opp"]
[Result "0-1"]

1. e4 {[%clk 0:09:59]} e5 {[%clk 0:09:58]} 2. Qh5 {[%clk 0:09:55]} Nc6
3. Qxf7+ {[%clk 0:09:50]} Kxf7 0-1
"""

FOOLS_MATE = """[Event "Test"]
[White "Opp"]
[Black "Me"]
[Result "0-1"]

1. f3 e5 2. g4 Qh4# 0-1
"""

ILLEGAL = """[Event "Test"]
[White "Me"]
[Black "Opp"]
[Result "1-0"]

1. e4 e5 2. Ke3 1-0
"""


def test_win_pct_formula():
    assert win_pct(EvalScore(cp=0)) == pytest.approx(50.0)
    assert win_pct(EvalScore(cp=100)) == pytest.approx(59.1, abs=0.2)
    assert win_pct(EvalScore(cp=-100)) == pytest.approx(40.9, abs=0.2)
    assert win_pct(EvalScore(mate=3)) == 100.0
    assert win_pct(EvalScore(mate=-2)) == 0.0
    assert win_pct(EvalScore(cp=10000)) == 100.0


def test_classification_thresholds():
    assert classify(25) == "blunder"
    assert classify(20) == "blunder"
    assert classify(19.9) == "mistake"
    assert classify(10) == "mistake"
    assert classify(5) == "inaccuracy"
    assert classify(4.9) == "good"
    assert classify(0) == "good"


def test_move_accuracy_bounds():
    assert move_accuracy(0) == pytest.approx(100.0, abs=0.01)
    assert 0 <= move_accuracy(50) < 20
    assert move_accuracy(500) == 0.0


def test_phase_detection():
    assert phase_of(chess.Board(), 1) == "opening"
    assert phase_of(chess.Board(), 20) == "middlegame"
    endgame = chess.Board("8/5k2/3p4/1p1Pp2p/pP2Pp1P/P4P1K/8/8 b - - 0 40")
    assert phase_of(endgame, 40) == "endgame"
    # Queens off but rooks on: material 20 <= 26 -> endgame by definition
    rook_ending = chess.Board(
        "r3k2r/pppp1ppp/8/8/8/8/PPPP1PPP/R3K2R w KQkq - 0 15")
    assert phase_of(rook_ending, 15) == "endgame"


def test_clock_parsing_and_buckets():
    assert parse_clock("[%clk 0:09:59.5]") == pytest.approx(599.5)
    assert parse_clock("no clock") is None
    assert clock_bucket(5) == "<10s"
    assert clock_bucket(45) == "30-60s"
    assert clock_bucket(600) == "3min+"
    assert clock_bucket(None) is None


def test_queen_hang_is_a_blunder():
    summary = analyze_games([make_game(QUEEN_HANG, result="L")],
                            StubEvaluator(), settings_key="stub")
    assert summary["games_analyzed"] == 1
    overall = summary["sections"]["overall"][0]
    assert overall["moves"] == 3
    assert overall["blunder"] >= 1
    worst = summary["worst_blunders"][0]
    assert worst["san"] == "Qxf7+"
    assert worst["classification"] == "blunder"
    assert worst["clock_s"] == 590.0
    # time spent on Qh5: 599 -> 595, no increment
    assert summary["conversion"]["games"] == 0
    assert summary["save"]["games"] == 1  # eval crashed below -2.00


def test_mate_delivery_and_conversion():
    game = make_game(FOOLS_MATE, color="black", result="W")
    summary = analyze_games([game], StubEvaluator(), settings_key="stub")
    assert summary["games_analyzed"] == 1
    assert summary["conversion"]["games"] == 1
    assert summary["conversion"]["score_pct"] == 100.0
    assert max(r["win_after"] for r in summary["worst_blunders"]) == 100.0


def test_illegal_pgn_reported_not_guessed():
    summary = analyze_games([make_game(ILLEGAL)], StubEvaluator(),
                            settings_key="stub")
    assert summary["games_analyzed"] == 0
    assert summary["games_skipped"] == 1
    assert "legality" in summary["skipped"][0]


def test_missing_pgn_skipped():
    game = make_game(None)
    summary = analyze_games([game], StubEvaluator(), settings_key="stub")
    assert summary["games_skipped"] == 1
    assert "no PGN" in summary["skipped"][0]


def test_cache_hit_miss(tmp_path):
    cache = EvalCache(tmp_path / "evals.sqlite")
    game = make_game(QUEEN_HANG, result="L")
    first = analyze_games([game], StubEvaluator(), cache=cache,
                          settings_key="stub;nodes=1")
    assert first["cache"]["misses"] > 0
    misses_after_first = first["cache"]["misses"]
    second = analyze_games([game], StubEvaluator(), cache=cache,
                           settings_key="stub;nodes=1")
    assert second["cache"]["misses"] == misses_after_first  # all hits
    # different settings = different cache entries
    third = analyze_games([game], StubEvaluator(), cache=cache,
                          settings_key="stub;nodes=2")
    assert third["cache"]["misses"] > first["cache"]["misses"]
    cache.close()


def test_aggregation_sections():
    games = [make_game(QUEEN_HANG, result="L", game_id="a"),
             make_game(FOOLS_MATE, color="black", result="W", game_id="b")]
    summary = analyze_games(games, StubEvaluator(), settings_key="stub",
                            min_opening_moves=1)
    sections = summary["sections"]
    assert {b["label"] for b in sections["by_color"]} == {"white", "black"}
    assert sections["by_phase"][0]["label"] == "opening"
    assert sections["by_daypart"][0]["label"] == "02:00-06:00"  # 10 UTC = 02 PT
    assert sections["by_clock"][0]["label"] == "3min+"
    assert sections["by_opening"][0]["moves"] == summary["player_moves"]
    overall = sections["overall"][0]
    assert overall["acpl"] is not None and overall["accuracy_est"] is not None
