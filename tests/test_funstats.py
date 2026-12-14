"""Fun piece-personality stats: exact board tracking on synthetic PGNs.

The same fixtures run through the JS port in tests/js/metrics.test.mjs;
both must produce identical aggregates (parity).
"""
from blunder_atlas.funstats import compute_fun_stats, render_fun_stats_html
from blunder_atlas.models import Game

SCHOLARS = """[Event "test"]
[White "Hero"]
[Black "Villain"]
[Result "1-0"]

1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0
"""

EN_PASSANT_CASTLE = """[Event "test"]
[White "Hero"]
[Black "Villain"]
[Result "*"]

1. e4 a6 2. e5 d5 3. exd6 cxd6 4. Nf3 Nf6 5. Bc4 e6 6. O-O Be7 *
"""

PROMOTION_RACE = """[Event "test"]
[White "Hero"]
[Black "Villain"]
[Result "*"]

1. h4 a5 2. h5 a4 3. h6 a3 4. hxg7 axb2 5. gxh8=Q bxa1=Q *
"""

FOOLS_MATE_BLACK = """[Event "test"]
[White "Villain"]
[Black "Hero"]
[Result "0-1"]

1. f3 e5 2. g4 Qh4# 0-1
"""

ILLEGAL = """[Event "test"]
[White "Hero"]
[Black "Villain"]
[Result "*"]

1. e4 e5 2. Ke3 *
"""


def _game(pgn, color="white", result="W"):
    return Game(source="pgn", game_id="", end_time=None, color=color,
                result=result, opponent="Villain", pgn=pgn)


def test_scholars_mate_personality():
    s = compute_fun_stats([_game(SCHOLARS)])
    assert s["games_parsed"] == 1 and s["games_skipped"] == 0
    assert s["moved"] == {"pawn": 1, "bishop": 1, "queen": 2}
    assert s["favorite_piece"] == {"piece": "queen", "count": 2}
    assert s["mates_by"] == {"queen": 1}
    assert s["rescue_piece"] == {"piece": "queen", "count": 1}
    assert s["rescue_basis"] == "checkmates"
    # Bc4 is attacked by the d-pawn's neighbour? No: the bishop is
    # defended by the e4 pawn's diagonal coverage of d5/f5 only.
    # The protected snapshot that fires is the queen on h5 being
    # attacked by Nf6 — undefended, so it must NOT count.
    assert s["protected"] == {}
    assert s["most_protected"] is None
    assert s["queen"]["avg_first_move"] == 3.0
    assert s["queen"]["survival_pct"] == 100.0
    assert s["first_capture"] == {"avg_move": 4.0,
                                  "player_first_pct": 100.0, "games": 1}
    headlines = [c["headline"] for c in s["cards"]]
    assert any("queen comes to the rescue" in h for h in headlines)
    assert "piece personality" in s["share_text"]


def test_en_passant_and_castling_tracked():
    s = compute_fun_stats([_game(EN_PASSANT_CASTLE, result="D")])
    assert s["games_parsed"] == 1
    # exd6 e.p. captures a pawn; cxd6 captures ours back.
    assert s["captures_by"] == {"pawn": 1}
    assert s["given_away"] == {"pawn": 1}
    assert s["moved"]["king"] == 1  # castling counts as a king move
    assert s["king"]["max_distance_from_home"] == 2
    assert s["first_capture"]["avg_move"] == 3.0
    assert s["queen"]["avg_first_move"] is None  # queen never moved
    assert s["queen"]["survival_pct"] == 100.0


def test_promotion_race_and_original_queen_survival():
    s = compute_fun_stats([_game(PROMOTION_RACE, result="D")])
    assert s["games_parsed"] == 1
    assert s["promotions"] == 1
    assert s["promotions_to"] == {"queen": 1}
    assert s["promotion_games"] == 1
    # bxa1=Q took our rook; the original queen on d1 still stands.
    assert s["given_away"] == {"pawn": 1, "rook": 1}
    assert s["most_given_away"] == {"piece": "rook", "count": 1}
    assert s["queen"]["survival_pct"] == 100.0
    assert s["queen"]["avg_first_move"] is None


def test_black_player_perspective():
    s = compute_fun_stats([_game(FOOLS_MATE_BLACK, color="black")])
    assert s["moved"] == {"pawn": 1, "queen": 1}
    assert s["mates_by"] == {"queen": 1}
    assert s["queen"]["avg_first_move"] == 2.0
    assert s["given_away"] == {}


def test_illegal_and_missing_pgn_skipped_never_guessed():
    s = compute_fun_stats([_game(ILLEGAL), _game(None), _game(SCHOLARS)])
    assert s["games_parsed"] == 1
    assert s["games_skipped"] == 2
    empty = compute_fun_stats([])
    assert empty["cards"] == [] and empty["share_text"] == ""
    assert render_fun_stats_html(empty) == ""


def test_render_cards_html():
    s = compute_fun_stats([_game(SCHOLARS), _game(FOOLS_MATE_BLACK,
                                                    color="black")])
    html_text = render_fun_stats_html(s)
    assert "piece personality" in html_text
    assert "based on 2 games" in html_text.lower()


def test_protected_piece_positive():
    pgn = """[Event "test"]
[White "Hero"]
[Black "Villain"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+
7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 *
"""
    s = compute_fun_stats([_game(pgn, result="D")])
    # After 8...d5 the c4 bishop is attacked by the pawn and
    # defended by the d2 knight at the start of White's turn.
    assert s["protected"] == {"bishop": 1}
    assert s["most_protected"] == {"piece": "bishop", "count": 1}
