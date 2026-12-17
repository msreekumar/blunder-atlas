"""Fun piece-personality stats from a player's own PGNs.

The joyful layer on top of the serious coaching: which piece you move
most, which one you keep giving away, which one comes to the rescue,
how adventurous your queen is, how far your king wanders. Exact board
tracking with python-chess (optional ``[engine]`` extra); games whose
PGN does not parse legally are skipped and counted, never guessed.
Per-game tallies merge only when the whole game resolves, so a skipped
game never half-counts. The JS port in docs/app.js mirrors these
definitions exactly (parity-tested, including on a real 4,090-game
dataset).

Definitions (stated so the numbers mean something):

- Favorite piece: most-moved non-pawn piece (pawns would win every
  time; their count is still reported in the raw totals).
- Given away: your non-pawn piece captured most often by the
  opponent. Pawn captures are reported separately.
- Rescue piece: the piece that delivered checkmate most often; if
  you have no mates in the sample, the piece that captured most.
- Most protected: at the start of each of your turns, your non-pawn, non-king
  pieces that are attacked *and* defended are counted by type — the
  piece type your army most often rallies around. Repeated positions
  count repeatedly; this is a habit measure, not a unique-position
  count. Pawn counts are in the raw totals.
- Queen adventures: average full-move number of your queen's first
  move, how often she is out by move 10, and how often your
  *original* queen is still on the board when the game ends
  (promoted queens do not count as her surviving).
- King walks: furthest Chebyshev distance your king reached from
  its starting square, and average king moves in your wins.
- Pawn heroes: promotions (and what they promoted to).
- First capture: average full-move number of the first capture of
  the game, and how often you made it.

v0.11 deepening:

- Threats and saves ("bodyguard" ranking): at the start of each of
  your turns, a non-pawn, non-king piece of yours is *threatened*
  when it is attacked and at least one of these holds: it has no
  defender, the cheapest attacker is worth less than the piece, or
  attackers outnumber defenders (values pawn 1, knight/bishop 3,
  rook 5, queen 9; attack maps are pseudo-legal geometry, pins
  ignored, matching the JS tracker). The outcome is classified from
  your reply and the opponent's next move: *moved away* (you moved
  that piece, castling's rook included), *defended* (you added a
  defender or removed every attacker — captured it, blocked it),
  *captured next* (the opponent took it on the immediately following
  move), or *ignored and survived* (none of the above; game ending
  with the piece alive counts here). Repeated snapshots of the same
  hanging piece count repeatedly — a habit measure. *Active save
  rate* = (moved + defended) / threats; *survival rate* =
  1 - captured-next / threats. The bodyguard piece is the highest
  active save rate among types with 30+ threats.
- Given away easily: of the times each piece type was captured, the
  share captured while it had no defender at all.
- Light vs dark bishop: every bishop action (moves, captures made,
  times captured, mates, threats, active saves) is split by the
  colour of square the bishop stands on — a bishop never changes
  square colour, so this tracks the original bishops by identity and
  promoted bishops by their promotion-square colour. Survival is
  original-bishop only: share of games each original bishop is still
  alive at the end. Bishop-pair keep rate: both original bishops
  alive just after your 20th move, among games that reach it.
- Trade quality: an *exchange sequence* is consecutive captures all
  landing on the same square (the classic recapture chain); a
  sequence of 2+ captures is a *trade*. Trade balance is material
  value you captured minus material value you lost inside trades
  (pawn 1, knight/bishop 3, rook 5, queen 9; promotions inside a
  sequence are not extra-credited). Unanswered single captures are
  not trades. Player-initiated trades are also split by the material
  balance just before the sequence (ahead / level / behind).
  Bishop-trade honesty checks: how often your bishop is captured by
  a knight or pawn, and how often that bishop was *active*
  (attacking 5+ squares — a labelled heuristic, not an engine
  verdict).
- Piece-coaching tip: rule-based, sample-gated (20+ trades), kind,
  number-cited. A clearly negative trade balance (or bishops
  repeatedly taken by knights/pawns while the balance is negative)
  triggers the Smirnov-inspired paraphrase "if you trade, make sure
  you are paid"; a clearly positive balance earns the affirmation;
  anything between is called roughly even. No LLM anywhere.
"""
from __future__ import annotations

import html
import io
from collections import Counter

from .models import Game

PIECE_NAMES = {1: "pawn", 2: "knight", 3: "bishop", 4: "rook",
               5: "queen", 6: "king"}
PIECE_GLYPHS = {"pawn": "♟", "knight": "♞", "bishop": "♝",
                "rook": "♜", "queen": "♛", "king": "♚"}
PIECE_VALUES = {"pawn": 1, "knight": 3, "bishop": 3, "rook": 5,
                "queen": 9, "king": 0}
THREAT_PIECES = ("knight", "bishop", "rook", "queen")
BODYGUARD_MIN_THREATS = 30
BISHOP_PREFERENCE_MIN_MOVES = 50
TRADE_TIP_MIN_TRADES = 20


def _chess():
    try:
        import chess
        import chess.pgn
    except ImportError as exc:  # pragma: no cover - environment guard
        raise RuntimeError(
            "fun stats need python-chess: pip install "
            "'blunder-atlas[engine]'") from exc
    return chess


def _top(counter: Counter, exclude: tuple[str, ...] = ()) -> dict | None:
    items = [(name, n) for name, n in counter.items()
             if name not in exclude and n > 0]
    if not items:
        return None
    name, n = max(items, key=lambda kv: (kv[1], kv[0]))
    return {"piece": name, "count": n}


def _round1(value: float | None) -> float | None:
    return None if value is None else round(value, 1)


def _round2(value: float | None) -> float | None:
    return None if value is None else round(value, 2)


def _pct(n: int, d: int) -> float | None:
    return _round1(100 * n / d) if d else None


def _square_colour(chess, square: int) -> str:
    # a1 is a dark square; a bishop never changes square colour.
    return "dark" if (chess.square_file(square)
                      + chess.square_rank(square)) % 2 == 0 else "light"


def _attacks_square(board, chess, from_sq: int, target: int) -> bool:
    """Pseudo-legal attack geometry (pins ignored), mirroring the JS
    tracker's funAttacksSquare exactly for parity."""
    piece = board.piece_at(from_sq)
    if piece is None or from_sq == target:
        return False
    df = chess.square_file(target) - chess.square_file(from_sq)
    dr = chess.square_rank(target) - chess.square_rank(from_sq)
    adf, adr = abs(df), abs(dr)
    if piece.piece_type == chess.PAWN:
        direction = 1 if piece.color == chess.WHITE else -1
        return dr == direction and adf == 1
    if piece.piece_type == chess.KNIGHT:
        return (adf, adr) in ((1, 2), (2, 1))
    if piece.piece_type == chess.KING:
        return adf <= 1 and adr <= 1
    straight = df == 0 or dr == 0
    diagonal = adf == adr
    if piece.piece_type == chess.BISHOP and not diagonal:
        return False
    if piece.piece_type == chess.ROOK and not straight:
        return False
    if piece.piece_type == chess.QUEEN and not straight and not diagonal:
        return False
    step_f = (df > 0) - (df < 0)
    step_r = (dr > 0) - (dr < 0)
    f = chess.square_file(from_sq) + step_f
    r = chess.square_rank(from_sq) + step_r
    while chess.square(f, r) != target:
        if board.piece_at(chess.square(f, r)) is not None:
            return False
        f += step_f
        r += step_r
    return True


def _attackers(board, chess, square: int, color) -> list:
    return [piece for sq, piece in board.piece_map().items()
            if piece.color == color
            and _attacks_square(board, chess, sq, square)]


def _bishop_mobility(board, chess, square: int) -> int:
    return sum(1 for target in range(64)
               if _attacks_square(board, chess, square, target))


def _material_balance(board, chess, player) -> int:
    total = 0
    for piece in board.piece_map().values():
        value = PIECE_VALUES[PIECE_NAMES[piece.piece_type]]
        total += value if piece.color == player else -value
    return total


def _empty_threat_row() -> dict:
    return {"threats": 0, "moved_away": 0, "defended": 0,
            "captured_next": 0, "ignored_survived": 0}


def _empty_bishop_row() -> dict:
    return {"moves": 0, "captures_by": 0, "given_away": 0,
            "mates_by": 0, "threats": 0, "active_saves": 0,
            "captured_next": 0, "original_survived": 0}


def compute_fun_stats(games: list[Game]) -> dict:
    """Aggregate piece-personality stats over games with PGN text."""
    chess = _chess()
    moved: Counter = Counter()
    captures_by: Counter = Counter()
    given_away: Counter = Counter()
    given_undefended: Counter = Counter()
    mates_by: Counter = Counter()
    protected: Counter = Counter()
    promotions_to: Counter = Counter()
    threats = {name: _empty_threat_row() for name in THREAT_PIECES}
    bishops = {colour: _empty_bishop_row()
               for colour in ("light", "dark")}
    bishop_pair = {"intact_at_move20": 0, "games_reached_move20": 0,
                   "intact_at_end": 0}
    trade_totals = {
        "trades": 0, "initiated_by_player": 0,
        "initiated_by_opponent": 0, "material_captured": 0,
        "material_lost": 0, "net_material": 0,
        "sequences_won": 0, "sequences_lost": 0, "sequences_level": 0,
        "bishop_captured_by_knight_pawn": 0,
        "active_bishop_captured_by_knight_pawn": 0,
        "bishop_captures_total": 0,
        "by_state": {state: {"trades": 0, "net_material": 0}
                     for state in ("ahead", "level", "behind")},
    }
    parsed = skipped = 0
    queen_first_moves: list[int] = []
    queen_out_by_10 = queen_survived = queen_games = 0
    king_max_distance = 0
    king_moves_in_wins: list[int] = []
    promotion_games = 0
    first_capture_moves: list[int] = []
    player_first_capture = first_capture_games = 0

    for game in games:
        if not game.pgn:
            skipped += 1
            continue
        try:
            parsed_game = chess.pgn.read_game(io.StringIO(game.pgn))
        except Exception:
            parsed_game = None
        if parsed_game is None or parsed_game.errors:
            # python-chess truncates at an illegal move and records
            # the error; a partial game must not half-count.
            skipped += 1
            continue
        board = parsed_game.board()
        # Variant/start-position games would break the identity
        # tracking below; only standard starts are counted.
        if board.board_fen() != chess.STARTING_BOARD_FEN:
            skipped += 1
            continue
        player = chess.WHITE if game.color == "white" else chess.BLACK
        opponent = not player
        # Identity map square -> (piece id, original type) so the
        # original queen's survival is tracked through promotions.
        identity: dict[int, tuple[int, int]] = {}
        next_id = 0
        for square, piece in board.piece_map().items():
            identity[square] = (next_id, piece.piece_type)
            next_id += 1
        queen_home = chess.D1 if player == chess.WHITE else chess.D8
        queen_id = identity.get(queen_home, (None, None))[0]
        king_home = chess.E1 if player == chess.WHITE else chess.E8
        bishop_homes = ([chess.C1, chess.F1] if player == chess.WHITE
                        else [chess.C8, chess.F8])
        original_bishops = {
            _square_colour(chess, sq): identity[sq][0]
            for sq in bishop_homes if sq in identity}
        queen_first = None
        king_moves = 0
        game_promotions = 0
        first_capture = None
        legal = True
        # Per-game tallies merge only if the whole game resolves.
        local = {
            "moved": Counter(), "captures_by": Counter(),
            "given_away": Counter(), "given_undefended": Counter(),
            "mates_by": Counter(), "protected": Counter(),
            "promotions_to": Counter(),
            "threats": {name: _empty_threat_row()
                        for name in THREAT_PIECES},
            "bishops": {colour: _empty_bishop_row()
                        for colour in ("light", "dark")},
            "king_max_distance": 0,
            "bishop_pair_at_move20": None,
            "captures": [],  # capture events for trade sequences
        }
        pending_threats: list[dict] = []   # awaiting opponent's reply
        try:
            moves = list(parsed_game.mainline_moves())
        except Exception:
            legal = False
            moves = []
        for ply, move in enumerate(moves):
            if not board.is_legal(move):
                legal = False
                break
            mover = board.turn
            piece = board.piece_at(move.from_square)
            if piece is None:  # pragma: no cover - legal_moves guard
                legal = False
                break
            piece_name = PIECE_NAMES[piece.piece_type]
            moving_identity = identity.get(move.from_square)
            moving_id = moving_identity[0] if moving_identity else None
            captured = board.piece_at(move.to_square)
            capture_square = move.to_square
            if board.is_en_passant(move):
                capture_square = chess.square(
                    chess.square_file(move.to_square),
                    chess.square_rank(move.from_square))
                captured = board.piece_at(capture_square) or \
                    chess.Piece(chess.PAWN, not mover)
            captured_identity = identity.get(capture_square) \
                if captured is not None else None
            captured_id = captured_identity[0] \
                if captured_identity else None
            fullmove = board.fullmove_number
            if mover == player:
                # Start of your turn: protected snapshot (v0.8) and
                # threatened pieces awaiting your reply (v0.11).
                turn_threats = []
                for square, own in board.piece_map().items():
                    if own.color != player or own.piece_type in (
                            chess.KING, chess.PAWN):
                        continue
                    attackers = _attackers(board, chess, square,
                                           opponent)
                    if not attackers:
                        continue
                    defenders = _attackers(board, chess, square,
                                           player)
                    if defenders:
                        local["protected"][
                            PIECE_NAMES[own.piece_type]] += 1
                    own_name = PIECE_NAMES[own.piece_type]
                    cheapest = min(
                        PIECE_VALUES[PIECE_NAMES[a.piece_type]]
                        for a in attackers)
                    if not defenders or cheapest < \
                            PIECE_VALUES[own_name] or \
                            len(attackers) > len(defenders):
                        ident = identity.get(square)
                        turn_threats.append({
                            "id": ident[0] if ident else None,
                            "piece": own_name,
                            "square": square,
                            "defenders_before": len(defenders),
                            "bishop_colour": _square_colour(chess, square)
                            if own.piece_type == chess.BISHOP else None,
                        })
                pending_threats = turn_threats
            if captured is not None:
                captured_name = PIECE_NAMES[captured.piece_type]
                local["captures"].append({
                    "ply": ply,
                    "by_player": mover == player,
                    "captured": captured_name,
                    "capturer": piece_name,
                    "square": move.to_square,
                    "material_before": _material_balance(
                        board, chess, player),
                    "bishop_active": (
                        captured.piece_type == chess.BISHOP
                        and captured.color == player
                        and _bishop_mobility(board, chess,
                                             capture_square) >= 5),
                })
                if first_capture is None:
                    first_capture = (fullmove, mover == player)
            if mover == player:
                local["moved"][piece_name] += 1
                if piece.piece_type == chess.BISHOP:
                    colour = _square_colour(chess, move.from_square)
                    local["bishops"][colour]["moves"] += 1
                    if captured is not None:
                        local["bishops"][colour]["captures_by"] += 1
                if captured is not None:
                    local["captures_by"][piece_name] += 1
                if piece.piece_type == chess.QUEEN and queen_first is None \
                        and moving_id == queen_id:
                    queen_first = fullmove
                if piece.piece_type == chess.KING:
                    king_moves += 1
                if move.promotion:
                    game_promotions += 1
                    local["promotions_to"][
                        PIECE_NAMES[move.promotion]] += 1
            else:
                if captured is not None and captured.color == player:
                    captured_name = PIECE_NAMES[captured.piece_type]
                    local["given_away"][captured_name] += 1
                    if not _attackers(board, chess, capture_square,
                                      player):
                        local["given_undefended"][captured_name] += 1
                    if captured.piece_type == chess.BISHOP:
                        colour = _square_colour(chess, capture_square)
                        local["bishops"][colour]["given_away"] += 1
            # Identity bookkeeping: capture removes, move relocates,
            # castling also relocates the rook.
            moving = identity.pop(move.from_square, None)
            identity.pop(capture_square, None) \
                if captured is not None else None
            if moving is not None:
                identity[move.to_square] = moving
            castled_rook_id = None
            if board.is_castling(move):
                rank = 0 if mover == chess.WHITE else 7
                if chess.square_file(move.to_square) == 6:  # kingside
                    rook_from, rook_to = chess.square(7, rank), \
                        chess.square(5, rank)
                else:
                    rook_from, rook_to = chess.square(0, rank), \
                        chess.square(3, rank)
                rook_identity = identity.pop(rook_from, None)
                if rook_identity is not None:
                    identity[rook_to] = rook_identity
                    castled_rook_id = rook_identity[0]
            board.push(move)
            if mover == player:
                if board.is_checkmate():
                    local["mates_by"][piece_name] += 1
                    if piece.piece_type == chess.BISHOP:
                        colour = _square_colour(chess, move.to_square)
                        local["bishops"][colour]["mates_by"] += 1
                king_square = board.king(player)
                if king_square is not None:
                    distance = max(
                        abs(chess.square_file(king_square)
                            - chess.square_file(king_home)),
                        abs(chess.square_rank(king_square)
                            - chess.square_rank(king_home)))
                    local["king_max_distance"] = max(
                        local["king_max_distance"], distance)
                if fullmove == 20 and \
                        local["bishop_pair_at_move20"] is None:
                    alive_ids = {pid for pid, _ in identity.values()}
                    local["bishop_pair_at_move20"] = all(
                        bid in alive_ids
                        for bid in original_bishops.values())
                # Classify this turn's threats from your reply.
                still_pending = []
                for threat in pending_threats:
                    row = local["threats"][threat["piece"]]
                    row["threats"] += 1
                    bishop_row = local["bishops"][
                        threat["bishop_colour"]] \
                        if threat["bishop_colour"] else None
                    if bishop_row is not None:
                        bishop_row["threats"] += 1
                    if threat["id"] is not None and threat["id"] in (
                            moving_id, castled_rook_id):
                        row["moved_away"] += 1
                        if bishop_row is not None:
                            bishop_row["active_saves"] += 1
                        continue
                    square_now = next(
                        (sq for sq, (pid, _) in identity.items()
                         if pid == threat["id"]), None) \
                        if threat["id"] is not None else None
                    if square_now is None:
                        # Should not happen (own move cannot capture
                        # own piece); count as survived, never guess
                        # a capture that did not occur.
                        row["ignored_survived"] += 1
                        continue
                    defenders_after = len(_attackers(
                        board, chess, square_now, player))
                    attackers_after = len(_attackers(
                        board, chess, square_now, opponent))
                    if defenders_after > threat["defenders_before"] \
                            or attackers_after == 0:
                        row["defended"] += 1
                        if bishop_row is not None:
                            bishop_row["active_saves"] += 1
                    else:
                        still_pending.append(threat)
                pending_threats = still_pending
            else:
                # Opponent's reply resolves last turn's threats.
                for threat in pending_threats:
                    row = local["threats"][threat["piece"]]
                    bishop_row = local["bishops"][
                        threat["bishop_colour"]] \
                        if threat["bishop_colour"] else None
                    if captured_id is not None and \
                            captured_id == threat["id"]:
                        row["captured_next"] += 1
                        if bishop_row is not None:
                            bishop_row["captured_next"] += 1
                    else:
                        row["ignored_survived"] += 1
                pending_threats = []
        if not legal:
            skipped += 1
            continue
        # Game ended after your move: pending threats survived.
        for threat in pending_threats:
            local["threats"][threat["piece"]]["ignored_survived"] += 1
        parsed += 1
        for target, source in (
                (moved, local["moved"]),
                (captures_by, local["captures_by"]),
                (given_away, local["given_away"]),
                (given_undefended, local["given_undefended"]),
                (mates_by, local["mates_by"]),
                (protected, local["protected"]),
                (promotions_to, local["promotions_to"])):
            target.update(source)
        for name in THREAT_PIECES:
            for key, value in local["threats"][name].items():
                threats[name][key] += value
        alive_ids = {pid for pid, _ in identity.values()}
        for colour in ("light", "dark"):
            for key, value in local["bishops"][colour].items():
                bishops[colour][key] += value
            if original_bishops.get(colour) in alive_ids:
                bishops[colour]["original_survived"] += 1
        if all(bid in alive_ids for bid in original_bishops.values()):
            bishop_pair["intact_at_end"] += 1
        if local["bishop_pair_at_move20"] is not None:
            bishop_pair["games_reached_move20"] += 1
            if local["bishop_pair_at_move20"]:
                bishop_pair["intact_at_move20"] += 1
        _merge_trades(trade_totals, local["captures"])
        king_max_distance = max(king_max_distance,
                                local["king_max_distance"])
        queen_games += 1
        if queen_first is not None:
            queen_first_moves.append(queen_first)
            if queen_first <= 10:
                queen_out_by_10 += 1
        if queen_id in alive_ids:
            queen_survived += 1
        if game.result == "W":
            king_moves_in_wins.append(king_moves)
        if game_promotions:
            promotion_games += 1
        if first_capture is not None:
            first_capture_games += 1
            first_capture_moves.append(first_capture[0])
            if first_capture[1]:
                player_first_capture += 1

    threat_stats = {}
    for name in THREAT_PIECES:
        row = dict(threats[name])
        row["active_save_pct"] = _pct(
            row["moved_away"] + row["defended"], row["threats"])
        row["survival_pct"] = _pct(
            row["threats"] - row["captured_next"], row["threats"])
        threat_stats[name] = row
    eligible = [name for name in THREAT_PIECES
                if threat_stats[name]["threats"]
                >= BODYGUARD_MIN_THREATS]
    bodyguard = None
    least_saved = None
    if eligible:
        best = max(eligible, key=lambda n: (
            threat_stats[n]["active_save_pct"], n))
        bodyguard = {"piece": best, **threat_stats[best]}
        worst = min(eligible, key=lambda n: (
            threat_stats[n]["survival_pct"], n))
        least_saved = {"piece": worst, **threat_stats[worst]}
    minor_preference = None
    if all(threat_stats[name]["threats"] >= BODYGUARD_MIN_THREATS
           for name in ("bishop", "knight")):
        bishop_row, knight_row = (threat_stats["bishop"],
                                  threat_stats["knight"])
        gap = _round1(bishop_row["active_save_pct"]
                      - knight_row["active_save_pct"])
        minor_preference = {
            "bishop": {**bishop_row,
                       "given_away_undefended_share": _pct(
                           given_undefended.get("bishop", 0),
                           given_away.get("bishop", 0))},
            "knight": {**knight_row,
                       "given_away_undefended_share": _pct(
                           given_undefended.get("knight", 0),
                           given_away.get("knight", 0))},
            "favorite": "bishop" if gap > 0 else
                        "knight" if gap < 0 else None,
            "active_save_gap_pp": gap,
        }
    bishop_stats = {}
    for colour in ("light", "dark"):
        row = dict(bishops[colour])
        row["original_survival_pct"] = _pct(
            row["original_survived"], parsed)
        row["active_save_pct"] = _pct(row["active_saves"],
                                      row["threats"])
        bishop_stats[colour] = row
    bishop_moves = sum(bishop_stats[c]["moves"]
                       for c in ("light", "dark"))
    preference = None
    if bishop_moves:
        colour = max(("light", "dark"),
                     key=lambda c: (bishop_stats[c]["moves"], c))
        preference = {
            "colour": colour,
            "moves": bishop_stats[colour]["moves"],
            "total_bishop_moves": bishop_moves,
            "share_pct": _pct(bishop_stats[colour]["moves"],
                              bishop_moves),
            "striking": bishop_moves
            >= BISHOP_PREFERENCE_MIN_MOVES
            and _pct(bishop_stats[colour]["moves"], bishop_moves)
            >= 55.0,
        }
    bishop_pair_stats = {
        **bishop_pair,
        "intact_at_move20_pct": _pct(
            bishop_pair["intact_at_move20"],
            bishop_pair["games_reached_move20"]),
        "intact_at_end_pct": _pct(bishop_pair["intact_at_end"], parsed),
        "games": parsed,
    }
    trades = dict(trade_totals)
    trades["avg_net_per_trade"] = _round2(
        trades["net_material"] / trades["trades"]) \
        if trades["trades"] else None
    trades["bishop_captured_by_knight_pawn_pct"] = _pct(
        trades["bishop_captured_by_knight_pawn"],
        trades["bishop_captures_total"])
    for state_row in trades["by_state"].values():
        state_row["avg_net_per_trade"] = _round2(
            state_row["net_material"] / state_row["trades"]) \
            if state_row["trades"] else None
    tip = piece_coaching_tip(trades)
    trades["tip"] = tip

    stats = {
        "games": parsed,
        "games_parsed": parsed,
        "games_skipped": skipped,
        "moved": dict(moved),
        "captures_by": dict(captures_by),
        "given_away": dict(given_away),
        "given_away_undefended": dict(given_undefended),
        "given_away_undefended_share": {
            name: _pct(given_undefended.get(name, 0), count)
            for name, count in given_away.items()},
        "mates_by": dict(mates_by),
        "protected": dict(protected),
        "promotions_to": dict(promotions_to),
        "promotions": sum(promotions_to.values()),
        "promotion_games": promotion_games,
        "favorite_piece": _top(moved, exclude=("pawn",)),
        "most_given_away": _top(given_away, exclude=("pawn", "king")),
        "rescue_piece": _top(mates_by) or _top(captures_by),
        "rescue_basis": "checkmates" if mates_by else "captures",
        "most_protected": _top(protected, exclude=("king", "pawn")),
        "threats": threat_stats,
        "bodyguard_piece": bodyguard,
        "least_saved_piece": least_saved,
        "minor_piece_preference": minor_preference,
        "bishops": bishop_stats,
        "bishop_preference": preference,
        "bishop_pair": bishop_pair_stats,
        "trades": trades,
        "piece_coaching_tip": tip,
        "queen": {
            "avg_first_move": _round1(
                sum(queen_first_moves) / len(queen_first_moves))
            if queen_first_moves else None,
            "moved_games": len(queen_first_moves),
            "out_by_move_10_pct": _round1(
                100 * queen_out_by_10 / queen_games) if queen_games else None,
            "survival_pct": _round1(
                100 * queen_survived / queen_games) if queen_games else None,
            "games": queen_games,
        },
        "king": {
            "max_distance_from_home": king_max_distance,
            "avg_moves_in_wins": _round1(
                sum(king_moves_in_wins) / len(king_moves_in_wins))
            if king_moves_in_wins else None,
            "wins": len(king_moves_in_wins),
        },
        "first_capture": {
            "avg_move": _round1(
                sum(first_capture_moves) / len(first_capture_moves))
            if first_capture_moves else None,
            "player_first_pct": _round1(
                100 * player_first_capture / first_capture_games)
            if first_capture_games else None,
            "games": first_capture_games,
        },
    }
    stats["cards"] = fun_cards(stats)
    stats["share_text"] = share_text(stats)
    return stats


def _merge_trades(totals: dict, captures: list[dict]) -> None:
    """Fold one game's capture events into trade totals.

    A trade is a maximal run of consecutive captures (one per ply)
    all landing on the same square, length 2+. Bishop-capture
    honesty counts cover every bishop capture, trade or not.
    """
    for event in captures:
        if not event["by_player"] and event["captured"] == "bishop":
            totals["bishop_captures_total"] += 1
            if event["capturer"] in ("knight", "pawn"):
                totals["bishop_captured_by_knight_pawn"] += 1
                if event["bishop_active"]:
                    totals["active_bishop_captured_by_knight_pawn"] += 1
    sequences: list[list[dict]] = []
    for event in captures:
        if sequences and event["ply"] == sequences[-1][-1]["ply"] + 1 \
                and event["square"] == sequences[-1][-1]["square"]:
            sequences[-1].append(event)
        else:
            sequences.append([event])
    for sequence in sequences:
        if len(sequence) < 2:
            continue
        captured_value = sum(PIECE_VALUES[e["captured"]]
                             for e in sequence if e["by_player"])
        lost_value = sum(PIECE_VALUES[e["captured"]]
                         for e in sequence if not e["by_player"])
        net = captured_value - lost_value
        totals["trades"] += 1
        totals["material_captured"] += captured_value
        totals["material_lost"] += lost_value
        totals["net_material"] += net
        if net > 0:
            totals["sequences_won"] += 1
        elif net < 0:
            totals["sequences_lost"] += 1
        else:
            totals["sequences_level"] += 1
        first = sequence[0]
        if first["by_player"]:
            totals["initiated_by_player"] += 1
            balance = first["material_before"]
            state = "ahead" if balance > 0 else \
                "behind" if balance < 0 else "level"
            totals["by_state"][state]["trades"] += 1
            totals["by_state"][state]["net_material"] += net
        else:
            totals["initiated_by_opponent"] += 1


def piece_coaching_tip(trades: dict) -> dict | None:
    """One kind, number-cited trade tip (Smirnov-inspired)."""
    count = trades.get("trades", 0)
    if count < TRADE_TIP_MIN_TRADES:
        return None
    net = trades["net_material"]
    avg = trades.get("avg_net_per_trade")
    if avg is None:
        avg = _round2(net / count)
    bishop_share = trades.get("bishop_captured_by_knight_pawn_pct")
    bishop_count = trades.get("bishop_captured_by_knight_pawn", 0)
    base = (f"Across {count:,} trades (recapture chains on one "
            f"square) you captured {trades['material_captured']:,} "
            f"points of material and lost "
            f"{trades['material_lost']:,}")
    attribution = ("Thinking habit inspired by GM Igor Smirnov's "
                   "approach, paraphrased in our own words.")
    if avg <= -0.2 or (net < 0 and bishop_share is not None
                       and bishop_share >= 40 and bishop_count >= 20):
        detail = (f"{base} — a net of {net:,} points "
                  f"({avg:+.2f} per trade).")
        if bishop_share is not None and bishop_count:
            detail += (f" Your bishop was taken by a knight or pawn "
                       f"{bishop_count:,} times "
                       f"({bishop_share:.0f}% of bishop captures).")
        detail += (" Before your next trade, ask what you are being "
                   "paid: a better piece, a weakness, a tempo — if "
                   "the answer is nothing, keep the piece. "
                   + attribution)
        return {"id": "trade_paid",
                "headline": "If you trade, make sure you are paid",
                "detail": detail, "based_on_trades": count}
    if avg >= 0.2:
        return {"id": "trade_paid_well",
                "headline": "You make them pay for trades",
                "detail": (f"{base} — a net of {net:+,} points "
                           f"({avg:+.2f} per trade). That is the "
                           f"Smirnov-inspired habit working: when "
                           f"you trade, you are being paid. Keep "
                           f"asking the question before each one. "
                           + attribution),
                "based_on_trades": count}
    return {"id": "trade_even",
            "headline": "Your trades are roughly even",
            "detail": (f"{base} — a net of {net:+,} points "
                       f"({avg:+.2f} per trade), close to break-even. "
                       f"The next level is asking, before each "
                       f"trade, what you are being paid beyond the "
                       f"material: a weakness, a tempo, their best "
                       f"piece gone. " + attribution),
            "based_on_trades": count}



def card_distinctiveness(stats: dict, card: dict) -> float:
    """How unusual this card's value is vs documented typical anchors
    (v0.13 audit: knight-given-away / army-rallies / trades-even are
    near-universal and sink unless the margin is large). Anchors are
    judgment calls from the 7-profile audit, not percentiles.
    Mirrors docs/app.js cardDistinctiveness exactly."""
    n = stats.get("games_parsed") or 1

    def margin(obj):
        vals = sorted((v for k, v in (obj or {}).items()
                       if k != "pawn"), reverse=True)
        return (100 * (vals[0] - vals[1]) / vals[0]
                if len(vals) > 1 and vals[0] else 0.0)

    cid = card["id"]
    if cid == "favorite":
        return margin(stats.get("moved")) + (
            15 if (stats.get("favorite_piece") or {}).get("piece")
            != "knight" else 0)
    if cid == "given-away":
        piece = (stats.get("most_given_away") or {}).get("piece")
        undef = (stats.get("given_away_undefended_share")
                 or {}).get(piece)
        return (margin(stats.get("given_away"))
                + (15 if piece != "knight" else 0)
                + (abs(undef - 40) / 2 if undef is not None else 0))
    if cid == "rescue":
        rescue = stats.get("rescue_piece") or {}
        return (abs(100 * rescue.get("count", 0) / n - 6) * 2
                + (20 if rescue.get("piece") != "queen" else 0))
    if cid == "favorite-child":
        return abs((stats.get("minor_piece_preference") or {})
                   .get("active_save_gap_pp") or 0) * 3
    if cid == "bodyguard":
        return max(0.0, ((stats.get("bodyguard_piece") or {})
                         .get("active_save_pct") or 70) - 70)
    if cid == "bishop-colour":
        pref = stats.get("bishop_preference") or {}
        return (pref.get("share_pct", 50) - 50) * 3 \
            if pref.get("striking") else 4.0
    if cid == "protected":
        return 25.0 if (stats.get("most_protected") or {}) \
            .get("piece") != "knight" else 6.0
    if cid == "bishop-pair":
        return abs(((stats.get("bishop_pair") or {})
                    .get("intact_at_move20_pct") or 30) - 30)
    if cid == "trade-tip":
        return 5.0 if (stats.get("piece_coaching_tip") or {}) \
            .get("id") == "trade_even" else 35.0
    if cid == "queen":
        queen = stats.get("queen") or {}
        return (abs((queen.get("avg_first_move") or 12.5) - 12.5) * 4
                + abs((queen.get("out_by_move_10_pct") or 35) - 35) / 2)
    if cid == "king":
        king = stats.get("king") or {}
        return (abs((king.get("avg_moves_in_wins") or 3.5) - 3.5) * 10
                + (10 if (king.get("max_distance_from_home") or 7) < 7
                   else 0))
    if cid == "pawns":
        return abs(100 * (stats.get("promotions") or 0) / n - 8) * 2
    if cid == "first-capture":
        first = stats.get("first_capture") or {}
        return (abs((first.get("player_first_pct") or 45) - 45)
                + abs((first.get("avg_move") or 6.5) - 6.5) * 5)
    return 10.0


def fun_cards(stats: dict) -> list[dict]:
    """Shareable, kind, number-cited cards from the aggregates."""
    n = stats["games_parsed"]
    if not n:
        return []
    cards = []

    def add(card_id, title, headline, detail, short_headline=None):
        card = {"id": card_id, "title": title,
                "headline": headline, "detail": detail,
                "based_on_games": n}
        if short_headline is not None:
            card["short_headline"] = short_headline
        cards.append(card)

    fav = stats.get("favorite_piece")
    if fav:
        add("favorite", "Your workhorse",
            f"Your {fav['piece']} is your favorite piece",
            f"You moved it {fav['count']:,} times across {n:,} games "
            f"(pawns excluded — they'd win every time).")
    given = stats.get("most_given_away")
    if given:
        pawns = stats["given_away"].get("pawn", 0)
        undefended = (stats.get("given_away_undefended_share")
                      or {}).get(given["piece"])
        extra = (f" {undefended:.0f}% of those captures found it "
                 f"with no defender at all."
                 if undefended is not None else "")
        add("given-away", "Most given away",
            f"Your {given['piece']} is the piece you give away most",
            f"Opponents captured it {given['count']:,} times in "
            f"{n:,} games.{extra} No shame — now you know which "
            f"piece to run the en-prise check for. (Pawns: "
            f"{pawns:,}, they don't count, they're pawns.)")
    rescue = stats.get("rescue_piece")
    if rescue:
        verb = ("delivered checkmate" if stats["rescue_basis"]
                == "checkmates" else "made the capture")
        add("rescue", "Rescue piece",
            f"Your {rescue['piece']} comes to the rescue",
            f"It {verb} {rescue['count']:,} times across {n:,} "
            f"games — your finisher.")
    minor = stats.get("minor_piece_preference")
    if minor:
        # Equal value (3 each), so this comparison reveals true
        # preference — queen/rook save rates are value-trivial.
        b, k = minor["bishop"], minor["knight"]
        if minor["favorite"]:
            headline = (f"You save your bishop "
                        f"{b['active_save_pct']:.0f}% under threat "
                        f"but your knight only "
                        f"{k['active_save_pct']:.0f}% — we know who "
                        f"the favorite child is"
                        if minor["favorite"] == "bishop" else
                        f"You save your knight "
                        f"{k['active_save_pct']:.0f}% under threat "
                        f"but your bishop only "
                        f"{b['active_save_pct']:.0f}% — we know who "
                        f"the favorite child is")
        else:
            headline = ("Your bishop and knight get equal "
                        "bodyguard duty")
        if minor["favorite"] == "bishop":
            short_headline = (
                f"You save bishops {b['active_save_pct']:.0f}%, "
                f"knights {k['active_save_pct']:.0f}% "
                f"— favorite child")
        elif minor["favorite"] == "knight":
            short_headline = (
                f"You save knights {k['active_save_pct']:.0f}%, "
                f"bishops {b['active_save_pct']:.0f}% "
                f"— favorite child")
        else:
            short_headline = headline
        add("favorite-child", "Favorite child", headline,
            f"Bishop and knight are worth the same, so this is "
            f"preference, not value: threatened "
            f"{b['threats']:,} vs {k['threats']:,} times across "
            f"{n:,} games, actively saved "
            f"{b['active_save_pct']:.0f}% vs "
            f"{k['active_save_pct']:.0f}%, surviving the next move "
            f"{b['survival_pct']:.0f}% vs {k['survival_pct']:.0f}%. "
            f"Given away with no defender: bishop "
            + (f"{b['given_away_undefended_share']:.0f}% of its "
               f"captures" if b['given_away_undefended_share']
               is not None else "never captured")
            + ", knight "
            + (f"{k['given_away_undefended_share']:.0f}%"
               if k['given_away_undefended_share'] is not None
               else "never captured")
            + ". (Queen and "
            f"rook save rates are in the details — of course you "
            f"save those, they're worth more.)",
            short_headline=short_headline)
    else:
        bodyguard = stats.get("bodyguard_piece")
        if bodyguard:
            add("bodyguard", "Bodyguard piece",
                f"You protect your {bodyguard['piece']} like family",
                f"When it was threatened ({bodyguard['threats']:,} "
                f"times across {n:,} games) you moved it or added a "
                f"defender {bodyguard['active_save_pct']:.0f}% of the "
                f"time, and it survived the next move "
                f"{bodyguard['survival_pct']:.0f}% of the time — your "
                f"most-guarded piece by choice, not just by habit.")
    preference = stats.get("bishop_preference")
    bishops = stats.get("bishops") or {}
    bishop_card = None
    if preference and preference.get("striking"):
        colour = preference["colour"]
        other = "dark" if colour == "light" else "light"
        bishop_card = (
            "bishop-colour", "Bishop preference",
            f"You're a {colour}-squared bishop person",
            f"You moved your {colour}-squared bishop "
            f"{preference['moves']:,} times "
            f"({preference['share_pct']:.0f}% of "
            f"{preference['total_bishop_moves']:,} bishop moves) "
            f"across {n:,} games, and the original survives "
            f"{bishops[colour]['original_survival_pct']:.0f}% of "
            f"games vs {bishops[other]['original_survival_pct']:.0f}% "
            f"for its partner. One bishop does the travelling; "
            f"make sure the other gets a job too.")
        add(*bishop_card)
    protected = stats.get("most_protected")
    if protected:
        add("protected", "Most protected",
            f"Your army rallies around your {protected['piece']}",
            f"At the start of your turns, it was attacked and defended "
            f"{protected['count']:,} times in {n:,} games — the "
            f"piece you refuse to lose.")
    if preference and not preference.get("striking") \
            and preference["total_bishop_moves"] \
            >= BISHOP_PREFERENCE_MIN_MOVES:
        colour = preference["colour"]
        add("bishop-colour", "Bishop preference",
            f"Your bishops share the work",
            f"{preference['share_pct']:.0f}% of your "
            f"{preference['total_bishop_moves']:,} bishop moves are "
            f"the {colour}-squared bishop across {n:,} games — "
            f"close to even, both bishops employed.")
    pair = stats.get("bishop_pair") or {}
    if pair.get("games_reached_move20", 0) >= 30 \
            and pair.get("intact_at_move20_pct") is not None:
        add("bishop-pair", "Bishop pair",
            f"You keep both bishops to move 20 in "
            f"{pair['intact_at_move20_pct']:.0f}% of games",
            f"Based on {pair['games_reached_move20']:,} games that "
            f"reached your 20th move. The pair is a long-term asset "
            f"— trading one away should buy something concrete.")
    tip = stats.get("piece_coaching_tip")
    if tip:
        add("trade-tip", "Piece coaching", tip["headline"],
            tip["detail"])
    queen = stats.get("queen") or {}
    if queen.get("avg_first_move") is not None:
        add("queen", "Queen adventures",
            f"Your queen joins the party around move "
            f"{queen['avg_first_move']:.0f}",
            f"She's out by move 10 in "
            f"{queen['out_by_move_10_pct']:.0f}% of games and still "
            f"standing at the end in {queen['survival_pct']:.0f}% of "
            f"{queen['games']:,} games.")
    king = stats.get("king") or {}
    if king.get("max_distance_from_home"):
        add("king", "King walks",
            f"Your king has wandered "
            f"{king['max_distance_from_home']} squares from home",
            f"In your wins he moves "
            f"{king['avg_moves_in_wins']:.1f} times a game on "
            f"average, based on {king['wins']:,} wins — a fighting "
            f"king, not a bystander."
            if king.get("avg_moves_in_wins") is not None else
            f"Based on {n:,} games.")
    if stats.get("promotions"):
        to = stats["promotions_to"]
        favourite = max(to, key=to.get) if to else "queen"
        add("pawns", "Pawn heroes",
            f"{stats['promotions']:,} of your pawns made it all "
            f"the way",
            f"Promotions in {stats['promotion_games']:,} of "
            f"{n:,} games, most often to a {favourite}.")
    first = stats.get("first_capture") or {}
    if first.get("avg_move") is not None:
        add("first-capture", "First blood",
            f"First capture lands around move {first['avg_move']:.0f}",
            f"You make it {first['player_first_pct']:.0f}% of the "
            f"time, based on {first['games']:,} games with a capture.")
    for card in cards:
        card["distinctiveness"] = round(
            card_distinctiveness(stats, card), 1)
    return [card for _, card in sorted(
        enumerate(cards),
        key=lambda pair: (-pair[1]["distinctiveness"], pair[0]))]


def share_text(stats: dict) -> str:
    cards = stats.get("cards") or fun_cards(stats)
    if not cards:
        return ""
    lines = [f"My Blunder Atlas piece personality "
             f"(based on {stats['games_parsed']:,} games):"]
    lines += [f"{PIECE_GLYPHS.get(_card_piece(c), '♟')} {c['headline']}"
              for c in cards[:5]]
    lines.append("Your personal chess coach, trained on your own "
                 "games — msreekumar.github.io/blunder-atlas")
    return "\n".join(lines)


def _card_piece(card: dict) -> str:
    for name in PIECE_GLYPHS:
        if name in card["headline"]:
            return name
    return "pawn"


def render_fun_stats_html(stats: dict | None) -> str:
    if not stats or not stats.get("cards"):
        return ""
    esc = html.escape
    cards = "".join(
        f"<div class='kpi fun-card'><b>{esc(c['headline'])}</b>"
        f"<span class='meaning'>{esc(c['detail'])}</span></div>"
        for c in stats["cards"])
    tip = stats.get("piece_coaching_tip")
    tip_html = (f"<p class='note'>♟ <b>Piece coaching:</b> "
                f"{esc(tip['headline'])} — {esc(tip['detail'])}</p>"
                if tip else "")
    return ("<div class='card'><h2>🎉 Your piece personality</h2>"
            "<p class='meaning'><b>What this means:</b> the joyful "
            "layer — which pieces you love, lose, protect, and win "
            "with. <b>What to do:</b> smile, then run the en-prise "
            "check for the one you give away.</p>"
            f"<div class='kpis'>{cards}</div>"
            f"{tip_html}"
            f"<p class='note'>Based on {stats['games_parsed']:,} "
            f"games with readable PGNs"
            + (f" ({stats['games_skipped']} skipped)"
               if stats.get("games_skipped") else "")
            + ".</p></div>")
