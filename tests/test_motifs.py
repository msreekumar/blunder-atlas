"""Motif-classifier tests on synthetic FENs — no Stockfish needed.

Each position is minimal and the motif unambiguous; best moves /
opponent replies are stubbed exactly as the engine would supply them.
"""
import pytest

chess = pytest.importorskip("chess")

from blunder_atlas.engine import EvalCache, EvalScore, MoveRecord  # noqa: E402
from blunder_atlas.motifs import (  # noqa: E402
    classify_candidate,
    classify_records,
    ensure_best_moves,
    see,
    summarize_motifs,
)


def motifs(result, direction):
    return [t["motif"] for t in result[direction]]


def test_missed_hanging_piece():
    # Black queen on e5 is en prise to Qxe5; White played Kg1.
    r = classify_candidate(
        "4k3/8/8/4q3/8/8/8/4QK2 w - - 0 1",
        played_uci="f1g1", best_uci="e1e5")
    assert "hanging_piece" in motifs(r, "missed")
    assert r["primary_motif"] == "hanging_piece"
    assert r["primary_direction"] == "missed"
    evidence = r["missed"][0]["evidence"]
    assert "e5" in evidence


def test_allowed_hanging_piece():
    # Qh5 walks into Qxh5.
    r = classify_candidate(
        "4q1k1/8/8/8/8/8/8/3Q1K2 w - - 0 1",
        played_uci="d1h5", best_uci="d1e2", opp_best_uci="e8h5")
    assert motifs(r, "allowed") == ["hanging_piece"]
    assert r["primary_direction"] == "allowed"


def test_missed_knight_fork():
    # Nc7+ forks king e8 and rook a8.
    r = classify_candidate(
        "r3k3/8/8/3N4/8/8/8/4K3 w - - 0 1",
        played_uci="e1e2", best_uci="d5c7")
    assert motifs(r, "missed") == ["fork"]
    assert set(r["missed"][0]["squares"]) == {"a8", "e8"}


def test_allowed_knight_fork():
    # ...Nc2 forks king e1 and rook a1.
    r = classify_candidate(
        "4k3/8/8/8/1n6/8/7P/R3K3 w - - 0 1",
        played_uci="h2h3", best_uci="e1d2", opp_best_uci="b4c2")
    assert motifs(r, "allowed") == ["fork"]
    assert r["primary_motif"] == "fork"


def test_missed_pin_exploit():
    # Knight e5 is pinned to the king by Re1 (defended by pawn d6, so
    # it is not simply hanging); Rxe5 exploits the pin.
    r = classify_candidate(
        "4k3/8/3p4/4n3/8/8/8/4RK2 w - - 0 1",
        played_uci="f1g1", best_uci="e1e5")
    assert "pin" in motifs(r, "missed")
    assert "hanging_piece" not in motifs(r, "missed")


def test_missed_skewer():
    # Ba4+ skewers king d7 with queen e8 behind.
    r = classify_candidate(
        "4q3/3k4/8/8/8/1B6/8/6K1 w - - 0 1",
        played_uci="g1h1", best_uci="b3a4")
    assert motifs(r, "missed") == ["skewer"]


def test_missed_discovered_check():
    # Ng6 uncovers Re1 against king e8.
    r = classify_candidate(
        "4k3/8/8/4N3/8/8/8/4RK2 w - - 0 1",
        played_uci="e1e2", best_uci="e5g6")
    assert "discovered_attack" in motifs(r, "missed")
    assert "discovered check" in r["missed"][0]["evidence"]


def test_missed_back_rank_mate_is_primary_over_missed_mate():
    r = classify_candidate(
        "6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1",
        played_uci="g1h1", best_uci="a1a8", mate_before=1)
    assert "back_rank_mate" in motifs(r, "missed")
    assert "missed_mate" in motifs(r, "missed")
    # Multi-tag, but the more specific motif is primary.
    assert r["primary_motif"] == "back_rank_mate"


def test_missed_mate_not_back_rank():
    # Scholar's mate Qxf7# was available; Qxe5+ was played.
    r = classify_candidate(
        "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 0 1",
        played_uci="h5e5", best_uci="h5f7", opp_best_uci="c6e5",
        mate_before=1)
    assert "missed_mate" in motifs(r, "missed")
    assert "back_rank_mate" not in motifs(r, "missed")
    assert r["primary_motif"] == "missed_mate"


def test_allowed_back_rank_mate():
    # b3 ignores ...Ra1# against the f2/g2/h2 shield.
    r = classify_candidate(
        "r5k1/8/8/8/8/8/1P3PPP/6K1 w - - 0 1",
        played_uci="b2b3", best_uci="f2f3", opp_best_uci="a8a1",
        mate_after=-1)
    assert "back_rank_mate" in motifs(r, "allowed")
    assert "allowed_mate" in motifs(r, "allowed")
    assert r["primary_motif"] == "back_rank_mate"
    assert r["primary_direction"] == "allowed"


def test_missed_trapped_piece():
    # g6 attacks bishop h7; its only flight g8 is covered by Ne7 and
    # g6 itself is defended by the knight.
    r = classify_candidate(
        "k7/4N2b/8/6P1/8/8/8/4K3 w - - 0 1",
        played_uci="e1e2", best_uci="g5g6")
    assert "trapped_piece" in motifs(r, "missed")


def test_missed_overloaded_defender():
    # Nc7 solely defends pawn e6 and rook a8 (attacked by Ra1);
    # Rxe6 overloads it.
    r = classify_candidate(
        "r5k1/2n5/4p3/8/8/8/8/R3RK2 w - - 0 1",
        played_uci="f1g1", best_uci="e1e6", opp_best_uci="c7e6")
    assert motifs(r, "missed") == ["overloaded_defender"]


def test_quiet_position_is_other():
    r = classify_candidate(
        chess.STARTING_FEN,
        played_uci="d2d4", best_uci="e2e4", opp_best_uci="d7d5")
    assert r["missed"] == [] and r["allowed"] == []
    assert r["primary_motif"] == "other"
    assert r["primary_direction"] is None


def test_see_accounting():
    board = chess.Board("4k3/8/8/4q3/8/8/8/4QK2 w - - 0 1")
    assert see(board, chess.Move.from_uci("e1e5")) == 900
    # Rook takes pinned knight defended by a pawn: net -200.
    board = chess.Board("4k3/8/3p4/4n3/8/8/8/4RK2 w - - 0 1")
    assert see(board, chess.Move.from_uci("e1e5")) == -200


def _record(**kw):
    base = dict(
        game_id="g1", move_number=20, san="Qh5", color="white",
        phase="middlegame", eval_before_cp=0, eval_after_cp=-900,
        mate_before=None, mate_after=None, win_before=50.0,
        win_after=5.0, win_loss_pp=45.0, cp_loss=900,
        classification="blunder", clock_s=120.0, time_spent_s=5.0,
        opening="Test", time_class="rapid", daypart="23:00-02:00",
        result="L", fen_before="4q1k1/8/8/8/8/8/8/3Q1K2 w - - 0 1",
        fen_after="4q1k1/8/8/7Q/8/8/8/5K2 b - - 0 1",
    )
    base.update(kw)
    return MoveRecord(**base)


def test_classify_records_threshold_and_summary():
    blunder = _record(best_move_uci="d1e2", best_move_san="Qe2",
                      opp_best_uci="e8h5", opp_best_san="Qxh5")
    small = _record(win_loss_pp=6.0, classification="inaccuracy")
    classified = classify_records([blunder, small], threshold_pp=10.0)
    assert len(classified) == 1
    assert classified[0]["primary_motif"] == "hanging_piece"
    summary = summarize_motifs(classified, total_moves=100)
    assert summary["candidates"] == 1
    assert summary["classified_pct"] == 100.0
    allowed = {r["motif"]: r for r in summary["allowed"]}
    assert allowed["hanging_piece"]["tagged"] == 1
    assert allowed["hanging_piece"]["per_100_moves"] == 1.0
    assert summary["by_phase"][0]["label"] == "middlegame"
    assert "allowed:hanging_piece" in summary["examples"]


class StubEvaluator:
    name = "Stubfish"

    def evaluate(self, fen):
        board = chess.Board(fen)
        move = next(iter(board.legal_moves), None)
        return EvalScore(cp=0, best_move_uci=move.uci() if move else None)


def test_ensure_best_moves_upgrades_old_cache(tmp_path):
    cache = EvalCache(tmp_path / "evals.sqlite")
    record = _record()
    # Pre-v0.3 cache entry: score only, no best move.
    cache.put(record.fen_before, "stub", EvalScore(cp=10))
    cache.commit()
    stats = ensure_best_moves([record], StubEvaluator(), cache, "stub")
    assert record.best_move_uci is not None
    assert record.opp_best_uci is not None
    assert stats["misses"] == 2  # both positions re-evaluated once
    # Upgrade preserves the original cached score (stub returns cp=0).
    assert cache.get(record.fen_before, "stub").cp == 10
    # Second pass is served from the upgraded cache.
    record2 = _record()
    stats2 = ensure_best_moves([record2], StubEvaluator(), cache, "stub")
    assert stats2 == {"hits": 2, "misses": 0}
    assert record2.best_move_san is not None
    cache.close()


def test_pawn_grab_is_not_hanging_piece_tag():
    # Qxe5 wins only a pawn (SEE +100): below the hanging threshold.
    r = classify_candidate(
        "4k3/8/8/4p3/8/8/8/4QK2 w - - 0 1",
        played_uci="f1g1", best_uci="e1e5")
    assert "hanging_piece" not in motifs(r, "missed")


def test_trapped_not_faked_by_check():
    # Best move is check; the enemy bishop's legal flights are
    # restricted by the check, which must not read as "trapped".
    r = classify_candidate(
        "4k3/8/8/8/1b6/8/8/4RK2 w - - 0 1",
        played_uci="f1g1", best_uci="e1e2")
    assert "trapped_piece" not in motifs(r, "missed")
