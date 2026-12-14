"""Fun piece-personality stats from a player's own PGNs.

The joyful layer on top of the serious coaching: which piece you move
most, which one you keep giving away, which one comes to the rescue,
how adventurous your queen is, how far your king wanders. Exact board
tracking with python-chess (optional ``[engine]`` extra); games whose
PGN does not parse legally are skipped and counted, never guessed.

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


def compute_fun_stats(games: list[Game]) -> dict:
    """Aggregate piece-personality stats over games with PGN text."""
    chess = _chess()
    moved: Counter = Counter()
    captures_by: Counter = Counter()
    given_away: Counter = Counter()
    mates_by: Counter = Counter()
    protected: Counter = Counter()
    promotions_to: Counter = Counter()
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
        queen_first = None
        king_moves = 0
        game_promotions = 0
        first_capture = None
        legal = True
        try:
            moves = list(parsed_game.mainline_moves())
        except Exception:
            legal = False
            moves = []
        for move in moves:
            if not board.is_legal(move):
                legal = False
                break
            mover = board.turn
            piece = board.piece_at(move.from_square)
            if piece is None:  # pragma: no cover - legal_moves guard
                legal = False
                break
            piece_name = PIECE_NAMES[piece.piece_type]
            captured = board.piece_at(move.to_square)
            if board.is_en_passant(move):
                captured = chess.Piece(chess.PAWN, not mover)
            fullmove = board.fullmove_number
            if mover == player:
                # At the start of your turn: which of your pieces are
                # attacked and defended right now?
                for square, own in board.piece_map().items():
                    if own.color != player or own.piece_type in (
                            chess.KING, chess.PAWN):
                        continue
                    if board.attackers(not player, square) and \
                            board.attackers(player, square):
                        protected[PIECE_NAMES[own.piece_type]] += 1
            if captured is not None and first_capture is None:
                first_capture = (fullmove, mover == player)
            if mover == player:
                moved[piece_name] += 1
                if captured is not None:
                    captures_by[piece_name] += 1
                if piece.piece_type == chess.QUEEN and queen_first is None \
                        and identity.get(move.from_square, (None,))[0] \
                        == queen_id:
                    queen_first = fullmove
                if piece.piece_type == chess.KING:
                    king_moves += 1
                if move.promotion:
                    game_promotions += 1
                    promotions_to[PIECE_NAMES[move.promotion]] += 1
            else:
                if captured is not None and captured.color == player:
                    given_away[PIECE_NAMES[captured.piece_type]] += 1
            # Identity bookkeeping: capture removes, move relocates,
            # castling also relocates the rook.
            moving_id = identity.pop(move.from_square, None)
            if board.is_en_passant(move):
                cap_square = chess.square(
                    chess.square_file(move.to_square),
                    chess.square_rank(move.from_square))
                identity.pop(cap_square, None)
            else:
                identity.pop(move.to_square, None)
            if moving_id is not None:
                identity[move.to_square] = moving_id
            if board.is_castling(move):
                rank = 0 if mover == chess.WHITE else 7
                if chess.square_file(move.to_square) == 6:  # kingside
                    rook_from, rook_to = chess.square(7, rank), \
                        chess.square(5, rank)
                else:
                    rook_from, rook_to = chess.square(0, rank), \
                        chess.square(3, rank)
                rook_id = identity.pop(rook_from, None)
                if rook_id is not None:
                    identity[rook_to] = rook_id
            board.push(move)
            if mover == player:
                if board.is_checkmate():
                    mates_by[piece_name] += 1
                king_square = board.king(player)
                if king_square is not None:
                    distance = max(
                        abs(chess.square_file(king_square)
                            - chess.square_file(king_home)),
                        abs(chess.square_rank(king_square)
                            - chess.square_rank(king_home)))
                    king_max_distance = max(king_max_distance, distance)
        if not legal:
            skipped += 1
            continue
        parsed += 1
        queen_games += 1
        if queen_first is not None:
            queen_first_moves.append(queen_first)
            if queen_first <= 10:
                queen_out_by_10 += 1
        if any(pid == queen_id for pid, _ in identity.values()):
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

    stats = {
        "games": parsed,
        "games_parsed": parsed,
        "games_skipped": skipped,
        "moved": dict(moved),
        "captures_by": dict(captures_by),
        "given_away": dict(given_away),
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


def fun_cards(stats: dict) -> list[dict]:
    """Shareable, kind, number-cited cards from the aggregates."""
    n = stats["games_parsed"]
    if not n:
        return []
    cards = []

    def add(card_id, title, headline, detail):
        cards.append({"id": card_id, "title": title,
                      "headline": headline, "detail": detail,
                      "based_on_games": n})

    fav = stats.get("favorite_piece")
    if fav:
        add("favorite", "Your workhorse",
            f"Your {fav['piece']} is your favorite piece",
            f"You moved it {fav['count']:,} times across {n:,} games "
            f"(pawns excluded — they'd win every time).")
    given = stats.get("most_given_away")
    if given:
        pawns = stats["given_away"].get("pawn", 0)
        add("given-away", "Most given away",
            f"Your {given['piece']} is the piece you give away most",
            f"Opponents captured it {given['count']:,} times in "
            f"{n:,} games. No shame — now you know which piece to "
            f"run the en-prise check for. (Pawns: {pawns:,}, they "
            f"don't count, they're pawns.)")
    rescue = stats.get("rescue_piece")
    if rescue:
        verb = ("delivered checkmate" if stats["rescue_basis"]
                == "checkmates" else "made the capture")
        add("rescue", "Rescue piece",
            f"Your {rescue['piece']} comes to the rescue",
            f"It {verb} {rescue['count']:,} times across {n:,} "
            f"games — your finisher.")
    protected = stats.get("most_protected")
    if protected:
        add("protected", "Most protected",
            f"Your army rallies around your {protected['piece']}",
            f"At the start of your turns, it was attacked and defended "
            f"{protected['count']:,} times in {n:,} games — the "
            f"piece you refuse to lose.")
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
    return cards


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
    return ("<div class='card'><h2>🎉 Your piece personality</h2>"
            "<p class='meaning'><b>What this means:</b> the joyful "
            "layer — which pieces you love, lose, protect, and win "
            "with. <b>What to do:</b> smile, then run the en-prise "
            "check for the one you give away.</p>"
            f"<div class='kpis'>{cards}</div>"
            f"<p class='note'>Based on {stats['games_parsed']:,} "
            f"games with readable PGNs"
            + (f" ({stats['games_skipped']} skipped)"
               if stats.get("games_skipped") else "")
            + ".</p></div>")
