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


# --- v0.11: threats/saves, bishop colour, trades (parity fixtures) ---

QUEEN_CAPTURED = "1. e4 e5 2. Qh5 Nc6 3. Nf3 Nf6 4. d3 Nxh5 *"
QUEEN_DEFENDED = "1. e4 e5 2. Qh5 Nf6 3. g4 *"
QUEEN_IGNORED = "1. e4 e5 2. Qh5 Nf6 3. d3 d6 *"
DARK_BISHOP = "1. d4 d5 2. Bg5 Nf6 *"
TRADE_LEVEL = "1. e4 d5 2. exd5 Qxd5 *"
BAD_TRADE = "1. e4 e5 2. Bc4 d6 3. Bxf7+ Kxf7 *"
BISHOP_TO_PAWN = ("1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. Bc4 b5 "
                  "5. Nf3 bxc4 *")
AHEAD_TRADE = "1. e4 d5 2. exd5 c6 3. dxc6 Nxc6 *"


def test_threat_outcomes_all_four():
    moved = compute_fun_stats([_game(SCHOLARS)])
    assert moved["threats"]["queen"]["moved_away"] == 1
    assert moved["threats"]["queen"]["active_save_pct"] == 100.0
    captured = compute_fun_stats([_game(QUEEN_CAPTURED, result="D")])
    assert captured["threats"]["queen"]["captured_next"] == 1
    assert captured["threats"]["queen"]["survival_pct"] == 0.0
    assert captured["given_away_undefended_share"]["queen"] == 100.0
    defended = compute_fun_stats([_game(QUEEN_DEFENDED, result="D")])
    assert defended["threats"]["queen"]["defended"] == 1
    ignored = compute_fun_stats([_game(QUEEN_IGNORED, result="D")])
    assert ignored["threats"]["queen"]["ignored_survived"] == 1
    assert ignored["threats"]["queen"]["active_save_pct"] == 0.0
    assert ignored["threats"]["queen"]["survival_pct"] == 100.0


def test_bodyguard_gate_and_ranking():
    one = compute_fun_stats([_game(SCHOLARS)])
    assert one["bodyguard_piece"] is None  # under 30 threats
    many = compute_fun_stats([_game(SCHOLARS)] * 30)
    assert many["bodyguard_piece"]["piece"] == "queen"
    assert many["bodyguard_piece"]["threats"] == 30
    assert many["bodyguard_piece"]["active_save_pct"] == 100.0
    assert any(c["id"] == "bodyguard" for c in many["cards"])


def test_bishop_colour_split():
    light = compute_fun_stats([_game(SCHOLARS)])
    assert light["bishops"]["light"]["moves"] == 1
    assert light["bishops"]["dark"]["moves"] == 0
    assert light["bishop_preference"]["colour"] == "light"
    assert light["bishop_preference"]["striking"] is False
    dark = compute_fun_stats([_game(DARK_BISHOP, result="D")])
    assert dark["bishops"]["dark"]["moves"] == 1
    assert dark["bishop_preference"]["colour"] == "dark"
    assert dark["bishops"]["dark"]["original_survival_pct"] == 100.0


def test_trade_sequences_and_states():
    level = compute_fun_stats([_game(TRADE_LEVEL, result="D")])
    assert level["trades"]["trades"] == 1
    assert level["trades"]["net_material"] == 0
    assert level["trades"]["by_state"]["level"]["trades"] == 1
    bad = compute_fun_stats([_game(BAD_TRADE, result="D")])
    assert bad["trades"]["trades"] == 1
    assert bad["trades"]["net_material"] == -2
    assert bad["trades"]["avg_net_per_trade"] == -2.0
    assert bad["bishops"]["light"]["given_away"] == 1
    assert bad["given_away_undefended_share"]["bishop"] == 100.0
    ahead = compute_fun_stats([_game(AHEAD_TRADE, result="D")])
    assert ahead["trades"]["by_state"]["ahead"]["trades"] == 1
    pawn = compute_fun_stats([_game(BISHOP_TO_PAWN, result="D")])
    assert pawn["trades"]["bishop_captured_by_knight_pawn"] == 1
    assert pawn["trades"]["bishop_captures_total"] == 1
    assert pawn["threats"]["bishop"]["captured_next"] == 1


def test_piece_coaching_tip_rules():
    from blunder_atlas.funstats import piece_coaching_tip
    assert piece_coaching_tip({"trades": 5}) is None
    neg = piece_coaching_tip({
        "trades": 25, "net_material": -10, "material_captured": 50,
        "material_lost": 60, "avg_net_per_trade": -0.4,
        "bishop_captured_by_knight_pawn": 12,
        "bishop_captured_by_knight_pawn_pct": 60.0})
    assert neg["id"] == "trade_paid"
    assert "make sure you are paid" in neg["headline"]
    assert "Smirnov" in neg["detail"]
    pos = piece_coaching_tip({
        "trades": 25, "net_material": 10, "material_captured": 60,
        "material_lost": 50, "avg_net_per_trade": 0.4,
        "bishop_captured_by_knight_pawn": 0,
        "bishop_captured_by_knight_pawn_pct": 0.0})
    assert pos["id"] == "trade_paid_well"
    even = piece_coaching_tip({
        "trades": 25, "net_material": 0, "material_captured": 50,
        "material_lost": 50, "avg_net_per_trade": 0.0,
        "bishop_captured_by_knight_pawn": 0,
        "bishop_captured_by_knight_pawn_pct": None})
    assert even["id"] == "trade_even"


def test_favorite_child_bishop_vs_knight():
    knight_saved = ("1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. d4 Nf6 "
                    "5. Nf3 c6 6. Bc4 b5 7. Bb3 b4 8. Ne2 *")
    s = compute_fun_stats([_game(knight_saved, result="D")] * 30
                          + [_game(BISHOP_TO_PAWN, result="D")] * 30)
    minor = s["minor_piece_preference"]
    assert minor["favorite"] == "knight"
    assert minor["knight"]["active_save_pct"] == 100.0
    assert minor["bishop"]["active_save_pct"] == 50.0
    card = next(c for c in s["cards"] if c["id"] == "favorite-child")
    assert "favorite child" in card["headline"]
    assert "worth the same" in card["detail"]
    # Share card uses the short headline: both percentages, one line.
    assert "100%" in card["short_headline"]
    assert "50%" in card["short_headline"]
    assert len(card["short_headline"]) <= 54
