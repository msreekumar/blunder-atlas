"""Layer 2 — tactic-motif classification of mistakes and blunders.

Heuristic, explainable labels — not ground truth. For each player move
whose win% loss clears a threshold (default >= 10pp, i.e. mistake or
blunder), we look in both directions:

- Missed tactic: the engine's best move in the position before the
  player's move was a tactic the player did not play.
- Allowed tactic: the opponent's best reply after the player's move
  was a tactic the move made possible.

A move can carry several tags per direction; a primary motif is chosen
by the documented priority below (most specific / most forcing first).
Every tag stores evidence: the pieces and squares involved.

Motifs: missed_mate / allowed_mate, back_rank_mate, hanging_piece,
fork, discovered_attack, skewer, pin, trapped_piece,
overloaded_defender, and other (no motif detected — reported honestly,
never force-labelled). Deflection is not implemented: it is not
cleanly detectable with these board heuristics, so we skip it rather
than guess.

Detection is board geometry (attackers/defenders, pins, SEE-style
capture accounting) applied to the best move / best reply, plus two
fallbacks when a direction otherwise has no tag: a capturable hanging
piece (SEE >= 200cp) that was available, and mate scores from the
engine. Precision limits: a quiet best move that *prepares* a tactic,
or a tactic whose point is two moves deep, will usually land in
"other". That share is reported, not hidden.
"""
from __future__ import annotations

from collections import Counter, defaultdict

# Primary-motif priority, most specific/forcing first.
PRIORITY = [
    "back_rank_mate",
    "missed_mate",
    "allowed_mate",
    "hanging_piece",
    "fork",
    "discovered_attack",
    "skewer",
    "pin",
    "trapped_piece",
    "overloaded_defender",
    "other",
]

VALUES = {1: 100, 2: 300, 3: 300, 4: 500, 5: 900, 6: 0}  # P N B R Q K


def _chess():
    try:
        import chess
    except ImportError as e:
        raise ImportError(
            'motif classification needs python-chess — install with: '
            'pip install "blunder-atlas[engine]"'
        ) from e
    return chess


def _piece_name(chess, piece) -> str:
    return chess.piece_name(piece.piece_type)


def see(board, move) -> int:
    """Static exchange evaluation (centipawns) of a capture move,
    from the mover's perspective. Non-captures return 0."""
    chess = _chess()
    if not board.is_capture(move):
        return 0
    target = move.to_square
    captured = board.piece_at(target)
    if captured is None:  # en passant
        captured_value = VALUES[chess.PAWN]
    else:
        captured_value = VALUES[captured.piece_type]
    gains = [captured_value]
    b = board.copy()
    attacker_value = VALUES[b.piece_at(move.from_square).piece_type]
    b.push(move)
    side = b.turn
    while True:
        attackers = b.attackers(side, target)
        if not attackers:
            break
        # Least valuable attacker recaptures.
        sq = min(attackers, key=lambda s: VALUES[b.piece_at(s).piece_type])
        gains.append(attacker_value - gains[-1])
        attacker_value = VALUES[b.piece_at(sq).piece_type]
        b.push(chess.Move(sq, target))
        side = not side
    for i in range(len(gains) - 2, -1, -1):
        gains[i] = -max(-gains[i], gains[i + 1])
    return gains[0]


def _ray_squares(chess, from_sq, to_sq):
    """Squares strictly between two aligned squares, or None."""
    ff, fr = chess.square_file(from_sq), chess.square_rank(from_sq)
    tf, tr = chess.square_file(to_sq), chess.square_rank(to_sq)
    df = (tf > ff) - (tf < ff)
    dr = (tr > fr) - (tr < fr)
    if df == 0 and dr == 0:
        return None
    if not (df == 0 or dr == 0 or abs(tf - ff) == abs(tr - fr)):
        return None
    squares = []
    f, r = ff + df, fr + dr
    while (f, r) != (tf, tr):
        squares.append(chess.square(f, r))
        f += df
        r += dr
    return squares


def _beyond(chess, from_sq, through_sq):
    """Squares beyond through_sq on the ray from from_sq, nearest first."""
    ff, fr = chess.square_file(from_sq), chess.square_rank(from_sq)
    tf, tr = chess.square_file(through_sq), chess.square_rank(through_sq)
    df = (tf > ff) - (tf < ff)
    dr = (tr > fr) - (tr < fr)
    if df == 0 and dr == 0:
        return []
    out = []
    f, r = tf + df, tr + dr
    while 0 <= f < 8 and 0 <= r < 8:
        out.append(chess.square(f, r))
        f += df
        r += dr
    return out


def _is_back_rank_mate(chess, board_before, move) -> bool:
    """Move delivers checkmate with rook/queen on the king's back rank,
    king trapped there by its own pawn shield (or board edge)."""
    b = board_before.copy()
    piece = b.piece_at(move.from_square)
    if piece is None or piece.piece_type not in (chess.ROOK, chess.QUEEN):
        return False
    b.push(move)
    if not b.is_checkmate():
        return False
    king_sq = b.king(b.turn)
    back_rank = 7 if b.turn == chess.BLACK else 0
    if chess.square_rank(king_sq) != back_rank:
        return False
    if chess.square_rank(move.to_square) != back_rank:
        return False
    # Pawn shield on the rank in front of the king.
    shield_rank = back_rank - 1 if b.turn == chess.BLACK else back_rank + 1
    kf = chess.square_file(king_sq)
    shield = sum(
        1 for f in (kf - 1, kf, kf + 1)
        if 0 <= f < 8
        and (p := b.piece_at(chess.square(f, shield_rank))) is not None
        and p.color == b.turn and p.piece_type == chess.PAWN
    )
    return shield >= 2


def _fork_tag(chess, board_after, move, attacker_color):
    piece = board_after.piece_at(move.to_square)
    if piece is None or piece.piece_type == chess.KING:
        return None
    targets = []
    for sq in board_after.attacks(move.to_square):
        target = board_after.piece_at(sq)
        if target is None or target.color == attacker_color:
            continue
        if target.piece_type == chess.KING or VALUES[target.piece_type] >= 300:
            targets.append(sq)
    if len(targets) < 2:
        return None
    # A fork matters when at least one target is worth more than the
    # forking piece, or the king is one of the targets.
    if not any(
        board_after.piece_at(sq).piece_type == chess.KING
        or VALUES[board_after.piece_at(sq).piece_type]
        > VALUES[piece.piece_type]
        for sq in targets
    ):
        return None
    names = ", ".join(
        f"{_piece_name(chess, board_after.piece_at(sq))} "
        f"on {chess.square_name(sq)}"
        for sq in sorted(targets)
    )
    return {
        "motif": "fork",
        "evidence": f"{_piece_name(chess, piece)} on "
                    f"{chess.square_name(move.to_square)} attacks {names}",
        "squares": [chess.square_name(s) for s in sorted(targets)],
    }


def _pin_tags(chess, board_before, board_after, move, attacker_color):
    tags = []
    enemy = not attacker_color
    moved = board_after.piece_at(move.to_square)
    # Capturing / attacking a piece that is pinned to its king.
    if board_before.is_capture(move):
        captured = board_before.piece_at(move.to_square)
        if captured is not None and captured.piece_type != chess.KING:
            pin_mask = board_before.pin(enemy, move.to_square)
            if pin_mask != chess.BB_ALL:
                tags.append({
                    "motif": "pin",
                    "evidence": f"captures {_piece_name(chess, captured)} on "
                                f"{chess.square_name(move.to_square)}, pinned "
                                "to its king",
                    "squares": [chess.square_name(move.to_square)],
                })
                return tags
    if moved is None or moved.piece_type not in (
            chess.BISHOP, chess.ROOK, chess.QUEEN):
        return tags
    # Creating an absolute pin: enemy minor+ piece now pinned by the
    # moved slider.
    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        for sq in board_after.pieces(pt, enemy):
            if board_after.pin(enemy, sq) == chess.BB_ALL:
                continue
            king_sq = board_after.king(enemy)
            between = _ray_squares(chess, move.to_square, king_sq)
            if between is not None and sq in between and all(
                board_after.piece_at(s) is None for s in between if s != sq
            ):
                tags.append({
                    "motif": "pin",
                    "evidence": f"{_piece_name(chess, moved)} on "
                                f"{chess.square_name(move.to_square)} pins "
                                f"{_piece_name(chess, board_after.piece_at(sq))} "
                                f"on {chess.square_name(sq)} to the king",
                    "squares": [chess.square_name(sq)],
                })
                return tags
    # Relative pin: enemy piece between the moved slider and its queen.
    queens = list(board_after.pieces(chess.QUEEN, enemy))
    for queen_sq in queens:
        between = _ray_squares(chess, move.to_square, queen_sq)
        if not between:
            continue
        blockers = [s for s in between if board_after.piece_at(s) is not None]
        if len(blockers) == 1:
            sq = blockers[0]
            piece = board_after.piece_at(sq)
            if piece.color == enemy and VALUES[piece.piece_type] >= 300:
                tags.append({
                    "motif": "pin",
                    "evidence": f"{_piece_name(chess, moved)} on "
                                f"{chess.square_name(move.to_square)} pins "
                                f"{_piece_name(chess, piece)} on "
                                f"{chess.square_name(sq)} to the queen "
                                f"on {chess.square_name(queen_sq)}",
                    "squares": [chess.square_name(sq),
                                chess.square_name(queen_sq)],
                })
                return tags
    return tags


def _skewer_tag(chess, board_after, move, attacker_color):
    moved = board_after.piece_at(move.to_square)
    if moved is None or moved.piece_type not in (
            chess.BISHOP, chess.ROOK, chess.QUEEN):
        return None
    enemy = not attacker_color
    for sq in board_after.attacks(move.to_square):
        target = board_after.piece_at(sq)
        if target is None or target.color != enemy:
            continue
        if not (target.piece_type == chess.KING
                or VALUES[target.piece_type] >= 500):
            continue
        for behind_sq in _beyond(chess, move.to_square, sq):
            behind = board_after.piece_at(behind_sq)
            if behind is None:
                continue
            if behind.color == enemy and VALUES[behind.piece_type] >= 300 \
                    and (target.piece_type == chess.KING
                         or VALUES[target.piece_type]
                         > VALUES[behind.piece_type]):
                return {
                    "motif": "skewer",
                    "evidence": f"{_piece_name(chess, moved)} on "
                                f"{chess.square_name(move.to_square)} skewers "
                                f"{_piece_name(chess, target)} on "
                                f"{chess.square_name(sq)} with "
                                f"{_piece_name(chess, behind)} behind on "
                                f"{chess.square_name(behind_sq)}",
                    "squares": [chess.square_name(sq),
                                chess.square_name(behind_sq)],
                }
            break  # only the first piece behind counts
    return None


def _discovered_tag(chess, board_before, board_after, move, attacker_color):
    enemy = not attacker_color
    for pt in (chess.BISHOP, chess.ROOK, chess.QUEEN):
        for slider_sq in board_before.pieces(pt, attacker_color):
            if slider_sq == move.from_square:
                continue
            between = _ray_squares(chess, slider_sq, move.from_square)
            if between is None:
                continue
            if any(board_before.piece_at(s) is not None for s in between):
                continue
            # The moved piece was the first blocker; what is behind it?
            for target_sq in _beyond(chess, slider_sq, move.from_square):
                target = board_before.piece_at(target_sq)
                if target is None:
                    continue
                if target.color == enemy and (
                    target.piece_type == chess.KING
                    or VALUES[target.piece_type] >= 500
                ) and target_sq in board_after.attacks(slider_sq):
                    kind = "discovered check" \
                        if target.piece_type == chess.KING \
                        else "discovered attack"
                    return {
                        "motif": "discovered_attack",
                        "evidence": f"moving from "
                                    f"{chess.square_name(move.from_square)} "
                                    f"uncovers {_piece_name(chess, board_before.piece_at(slider_sq))} "
                                    f"on {chess.square_name(slider_sq)} — "
                                    f"{kind} on {_piece_name(chess, target)} "
                                    f"on {chess.square_name(target_sq)}",
                        "squares": [chess.square_name(slider_sq),
                                    chess.square_name(target_sq)],
                    }
                break
    return None


def _trapped_squares(chess, board, attacker_color):
    """Enemy pieces (minor+) attacked with no safe flight square.
    A flight square is safe if unattacked, defended by the enemy, or
    a capture with non-negative SEE. Returns {} if the enemy king is
    in check (legal-move restriction would fake 'no escape')."""
    enemy = not attacker_color
    if board.is_check() and board.turn == enemy:
        return {}
    trapped = {}
    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        for sq in board.pieces(pt, enemy):
            if not board.is_attacked_by(attacker_color, sq):
                continue
            probe = board.copy()
            probe.turn = enemy
            escapes = []
            for m in probe.legal_moves:
                if m.from_square != sq:
                    continue
                if probe.is_capture(m) and see(probe, m) >= 0:
                    escapes.append(m)
                    continue
                attackers = board.attackers(attacker_color, m.to_square)
                defenders = board.attackers(enemy, m.to_square) - {sq}
                if not attackers or defenders:
                    escapes.append(m)
            if not escapes:
                trapped[sq] = board.piece_at(sq)
    return trapped


def _trapped_tags(chess, board_before, board_after, move, attacker_color):
    """Only pieces trapped *by this move*: already-trapped pieces and
    pieces the move does not attack or cut off are not credited."""
    before = _trapped_squares(chess, board_before, attacker_color)
    after = _trapped_squares(chess, board_after, attacker_color)
    for sq, piece in after.items():
        if sq in before:
            continue
        if sq not in board_after.attacks(move.to_square) \
                and move.to_square not in board_after.attacks(sq):
            continue
        return [{
            "motif": "trapped_piece",
            "evidence": f"{_piece_name(chess, piece)} on "
                        f"{chess.square_name(sq)} is attacked and "
                        "has no safe square",
            "squares": [chess.square_name(sq)],
        }]
    return []


def _overloaded_tag(chess, board_before, move, attacker_color):
    """Narrow, clean case: the move captures a piece whose sole
    defender also solely defends another valuable piece that the
    attacker already attacks — recapturing abandons the second piece."""
    if not board_before.is_capture(move):
        return None
    enemy = not attacker_color
    defenders = board_before.attackers(enemy, move.to_square)
    if len(defenders) != 1:
        return None
    defender_sq = next(iter(defenders))
    defender = board_before.piece_at(defender_sq)
    if defender.piece_type == chess.KING:
        return None
    for pt in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN):
        for sq in board_before.pieces(pt, enemy):
            if sq == move.to_square or sq == defender_sq:
                continue
            if not board_before.is_attacked_by(attacker_color, sq):
                continue
            if set(board_before.attackers(enemy, sq)) == {defender_sq}:
                return {
                    "motif": "overloaded_defender",
                    "evidence": f"{_piece_name(chess, defender)} on "
                                f"{chess.square_name(defender_sq)} solely "
                                f"defends both {chess.square_name(move.to_square)} "
                                f"and {_piece_name(chess, board_before.piece_at(sq))} "
                                f"on {chess.square_name(sq)}",
                    "squares": [chess.square_name(defender_sq),
                                chess.square_name(sq)],
                }
    return None


def tactic_tags(board, move, mate_in: int | None = None) -> list[dict]:
    """Motif tags for `move` played by the side to move on `board`.
    mate_in: engine mate distance for the mover after this move
    (positive = mover mates), if known."""
    chess = _chess()
    attacker = board.turn
    board_after = board.copy()
    board_after.push(move)
    tags: list[dict] = []

    if board_after.is_checkmate():
        if _is_back_rank_mate(chess, board, move):
            tags.append({
                "motif": "back_rank_mate",
                "evidence": f"{board.san(move)} is back-rank mate",
                "squares": [chess.square_name(move.to_square)],
            })
        tags.append({
            "motif": "mate",
            "evidence": f"{board.san(move)} is checkmate",
            "squares": [chess.square_name(move.to_square)],
        })
    elif mate_in is not None and 0 < mate_in <= 3:
        # Forced mate the mover can deliver; back-rank if the move is a
        # rook/queen check on the back rank against a pawn-shielded king.
        king_sq = board_after.king(not attacker)
        back_rank = 7 if not attacker == chess.BLACK else 0
        moved = board_after.piece_at(move.to_square)
        if board_after.is_check() and moved is not None \
                and moved.piece_type in (chess.ROOK, chess.QUEEN) \
                and chess.square_rank(move.to_square) == back_rank \
                and chess.square_rank(king_sq) == back_rank:
            tags.append({
                "motif": "back_rank_mate",
                "evidence": f"{board.san(move)} starts a back-rank mate "
                            f"in {mate_in}",
                "squares": [chess.square_name(move.to_square)],
            })
        tags.append({
            "motif": "mate",
            "evidence": f"{board.san(move)} leads to mate in {mate_in}",
            "squares": [chess.square_name(move.to_square)],
        })

    if board.is_capture(move) and see(board, move) >= 200:
        captured = board.piece_at(move.to_square)
        name = _piece_name(chess, captured) if captured else "pawn"
        tags.append({
            "motif": "hanging_piece",
            "evidence": f"{board.san(move)} wins the {name} on "
                        f"{chess.square_name(move.to_square)} "
                        f"(SEE +{see(board, move)}cp)",
            "squares": [chess.square_name(move.to_square)],
        })

    for tag in (
        _fork_tag(chess, board_after, move, attacker),
        _discovered_tag(chess, board, board_after, move, attacker),
        _skewer_tag(chess, board_after, move, attacker),
        _overloaded_tag(chess, board, move, attacker),
    ):
        if tag:
            tags.append(tag)
    tags.extend(_pin_tags(chess, board, board_after, move, attacker))
    tags.extend(_trapped_tags(chess, board, board_after, move, attacker))
    return tags


def _hanging_scan(board) -> dict | None:
    """Fallback: best capturable hanging piece for the side to move."""
    chess = _chess()
    best = None
    for move in board.legal_moves:
        if board.is_capture(move):
            gain = see(board, move)
            if gain >= 200 and (best is None or gain > best[0]):
                best = (gain, move)
    if best is None:
        return None
    gain, move = best
    captured = board.piece_at(move.to_square)
    name = _piece_name(chess, captured) if captured else "pawn"
    return {
        "motif": "hanging_piece",
        "evidence": f"{name} on {chess.square_name(move.to_square)} was "
                    f"en prise ({board.san(move)} wins SEE +{gain}cp)",
        "squares": [chess.square_name(move.to_square)],
    }


def _rename_mate(tags: list[dict], direction: str) -> list[dict]:
    out = []
    for tag in tags:
        if tag["motif"] == "mate":
            tag = {**tag, "motif": f"{direction}_mate"}
        out.append(tag)
    return out


def _primary(tags: list[dict]) -> str:
    if not tags:
        return "other"
    return min((t["motif"] for t in tags), key=PRIORITY.index)


def classify_candidate(
    fen_before: str,
    played_uci: str,
    best_uci: str | None = None,
    opp_best_uci: str | None = None,
    mate_before: int | None = None,
    mate_after: int | None = None,
) -> dict:
    """Classify one mistake/blunder.

    mate_before / mate_after are from the player's perspective
    (positive = player mates). Returns missed/allowed tag lists with
    evidence, per-direction primary, and an overall primary motif
    (highest priority tag; ties go to the missed direction)."""
    chess = _chess()
    board = chess.Board(fen_before)
    played = chess.Move.from_uci(played_uci)

    missed: list[dict] = []
    if best_uci and best_uci != played_uci:
        best = chess.Move.from_uci(best_uci)
        if best in board.legal_moves:
            missed = _rename_mate(
                tactic_tags(board, best, mate_in=mate_before), "missed")
    if mate_before is not None and mate_before > 0 \
            and not any(t["motif"] in ("missed_mate", "back_rank_mate")
                        for t in missed):
        # A forced mate existed and the played move was not it (the
        # caller only classifies moves that lost >= threshold win%).
        missed.append({
            "motif": "missed_mate",
            "evidence": f"mate in {mate_before} was available",
            "squares": [],
        })
    if not missed:
        scan = _hanging_scan(board)
        # Only a missed hanging piece if the player didn't take it.
        if scan and scan["squares"] != [chess.square_name(played.to_square)]:
            missed = [scan]

    board_after = board.copy()
    board_after.push(played)
    allowed: list[dict] = []
    if opp_best_uci and not board_after.is_game_over():
        reply = chess.Move.from_uci(opp_best_uci)
        if reply in board_after.legal_moves:
            allowed = _rename_mate(
                tactic_tags(board_after, reply,
                            mate_in=-mate_after if mate_after else None),
                "allowed")
    if mate_after is not None and mate_after < 0 \
            and not any(t["motif"] in ("allowed_mate", "back_rank_mate")
                        for t in allowed):
        allowed.append({
            "motif": "allowed_mate",
            "evidence": f"allows mate in {-mate_after}",
            "squares": [],
        })
    if not allowed and not board_after.is_game_over():
        scan = _hanging_scan(board_after)
        if scan:
            allowed = [scan]

    missed_primary = _primary(missed)
    allowed_primary = _primary(allowed)
    if missed_primary == "other":
        primary, primary_direction = allowed_primary, "allowed"
    elif allowed_primary == "other" or \
            PRIORITY.index(missed_primary) <= PRIORITY.index(allowed_primary):
        primary, primary_direction = missed_primary, "missed"
    else:
        primary, primary_direction = allowed_primary, "allowed"
    if primary == "other":
        primary_direction = None
    return {
        "missed": missed,
        "allowed": allowed,
        "missed_primary": missed_primary,
        "allowed_primary": allowed_primary,
        "primary_motif": primary,
        "primary_direction": primary_direction,
    }


def ensure_best_moves(records, evaluator, cache, settings_key) -> dict:
    """Fill best-move fields on candidate records, re-evaluating only
    the positions that need it. Old cache entries (pre-v0.3) have no
    best move: those positions are re-evaluated once and the cache
    entry is upgraded in place. Returns cache hit/miss counts for
    this stage."""
    chess = _chess()
    hits = misses = 0

    def best_for(fen: str) -> str | None:
        nonlocal hits, misses
        board = chess.Board(fen)
        if board.is_game_over():
            return None
        cached = cache.get(fen, settings_key) if cache is not None else None
        if cached is not None and cached.best_move_uci:
            hits += 1
            return cached.best_move_uci
        misses += 1
        score = evaluator.evaluate(fen)
        if cache is not None:
            # Upgrading an old entry: keep the original score, add only
            # the best move, so historical evals don't drift.
            if cached is not None:
                score = type(score)(cp=cached.cp, mate=cached.mate,
                                    best_move_uci=score.best_move_uci)
            cache.put(fen, settings_key, score)
        return score.best_move_uci

    for record in records:
        if not record.best_move_uci:
            record.best_move_uci = best_for(record.fen_before)
            if record.best_move_uci:
                board = chess.Board(record.fen_before)
                record.best_move_san = board.san(
                    chess.Move.from_uci(record.best_move_uci))
        if not record.opp_best_uci and record.fen_after:
            record.opp_best_uci = best_for(record.fen_after)
            if record.opp_best_uci:
                board = chess.Board(record.fen_after)
                record.opp_best_san = board.san(
                    chess.Move.from_uci(record.opp_best_uci))
    if cache is not None:
        cache.commit()
    return {"hits": hits, "misses": misses}


def classify_records(records, threshold_pp: float = 10.0) -> list[dict]:
    """Classify every record at/above the win%-loss threshold.
    Records are engine.MoveRecord objects with best-move fields set
    (see ensure_best_moves)."""
    chess = _chess()
    classified = []
    for r in records:
        if r.win_loss_pp < threshold_pp:
            continue
        board = chess.Board(r.fen_before)
        played = next(
            (m for m in board.legal_moves if board.san(m) == r.san), None)
        if played is None:
            continue
        result = classify_candidate(
            fen_before=r.fen_before,
            played_uci=played.uci(),
            best_uci=r.best_move_uci,
            opp_best_uci=r.opp_best_uci,
            mate_before=r.mate_before,
            mate_after=r.mate_after,
        )
        classified.append({
            "game_id": r.game_id,
            "move_number": r.move_number,
            "color": r.color,
            "phase": r.phase,
            "opening": r.opening,
            "played_san": r.san,
            "played_uci": played.uci(),
            "best_san": r.best_move_san,
            "best_uci": r.best_move_uci,
            "opp_best_san": r.opp_best_san,
            "opp_best_uci": r.opp_best_uci,
            "opp_played_san": r.opp_played_san,
            "win_before": r.win_before,
            "win_after": r.win_after,
            "win_loss_pp": r.win_loss_pp,
            "classification": r.classification,
            "clock_s": r.clock_s,
            "fen_before": r.fen_before,
            **result,
        })
    return classified


def summarize_motifs(classified: list[dict], total_moves: int,
                     threshold_pp: float = 10.0) -> dict:
    n = len(classified)

    def direction_table(direction: str) -> list[dict]:
        counts: Counter = Counter()
        primary_counts: Counter = Counter()
        for c in classified:
            for tag in c[direction]:
                counts[tag["motif"]] += 1
            primary_counts[c[f"{direction}_primary"]] += 1
        rows = []
        for motif in PRIORITY:
            if motif in ("missed_mate", "allowed_mate") and \
                    not motif.startswith(direction):
                continue
            if counts[motif] == 0 and primary_counts[motif] == 0:
                continue
            rows.append({
                "motif": motif,
                "tagged": counts[motif],
                "primary": primary_counts[motif],
                "share_of_candidates_pct":
                    round(100 * counts[motif] / n, 1) if n else None,
                "per_100_moves":
                    round(100 * counts[motif] / total_moves, 2)
                    if total_moves else None,
            })
        return sorted(rows, key=lambda r: -r["tagged"])

    def split(key: str) -> list[dict]:
        groups: dict[str, list[dict]] = defaultdict(list)
        for c in classified:
            groups[str(c[key])].append(c)
        rows = []
        for label, items in sorted(groups.items(), key=lambda kv: -len(kv[1])):
            primaries = Counter(c["primary_motif"] for c in items)
            top = max((m for m in primaries if m != "other"),
                      key=lambda m: primaries[m], default=None)
            rows.append({
                "label": label,
                "candidates": len(items),
                "classified": sum(c["primary_motif"] != "other"
                                  for c in items),
                "classified_pct": round(
                    100 * sum(c["primary_motif"] != "other" for c in items)
                    / len(items), 1),
                "top_primary_motif": top,
                "top_primary_count": primaries[top] if top else 0,
            })
        return rows

    examples: dict[str, list[dict]] = {}
    for direction in ("missed", "allowed"):
        by_motif: dict[str, list[dict]] = defaultdict(list)
        for c in classified:
            for tag in c[direction]:
                by_motif[tag["motif"]].append(c)
        for motif, items in by_motif.items():
            top = sorted(items, key=lambda c: -c["win_loss_pp"])[:3]
            examples[f"{direction}:{motif}"] = [
                {
                    "game_id": c["game_id"],
                    "move_number": c["move_number"],
                    "color": c["color"],
                    "phase": c["phase"],
                    "played_san": c["played_san"],
                    "best_san": c["best_san"],
                    "opp_best_san": c["opp_best_san"],
                    "win_loss_pp": c["win_loss_pp"],
                    "fen_before": c["fen_before"],
                    "evidence": [t["evidence"] for t in c[direction]
                                 if t["motif"] == motif],
                }
                for c in top
            ]

    classified_n = sum(c["primary_motif"] != "other" for c in classified)
    return {
        "threshold_pp": threshold_pp,
        "candidates": n,
        "total_player_moves": total_moves,
        "classified": classified_n,
        "classified_pct": round(100 * classified_n / n, 1) if n else None,
        "other": n - classified_n,
        "missed": direction_table("missed"),
        "allowed": direction_table("allowed"),
        "by_phase": split("phase"),
        "by_color": split("color"),
        "examples": examples,
        "note": "Motif labels are heuristic (board geometry on the "
                "engine best move / best reply), not ground truth. "
                "Tagged counts are multi-label and can exceed the "
                "candidate count; primary counts sum to candidates "
                "per direction. 'Other' means no motif was detected, "
                "not that the move was fine.",
    }
