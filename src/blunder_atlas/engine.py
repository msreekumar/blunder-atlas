"""Layer 1 — engine analysis with a local Stockfish (optional [engine] extra).

Stockfish is an external GPLv3 binary invoked over UCI via python-chess;
it is never vendored. Every evaluated position is cached (SQLite under
data/cache, gitignored) keyed by FEN + engine settings, so re-runs and
overlapping games are incremental.

Definitions (also stated in the report):
- Win% uses the Lichess formula on centipawns from the player's side:
  50 + 50 * (2 / (1 + exp(-0.00368208 * cp)) - 1). Mate scores map to
  100 / 0 win% and to +/-1000 cp for cp-loss purposes.
- Classification by win% loss on the player's move: blunder >= 20pp,
  mistake >= 10pp, inaccuracy >= 5pp, otherwise good.
- Cp loss is capped: evals are clamped to +/-1000cp before differencing,
  so one mate-score swing cannot dominate ACPL.
- Accuracy estimate is the Lichess per-move formula averaged:
  103.1668 * exp(-0.04354 * win%loss) - 3.1669, clamped to 0-100.
  It is an estimate, labelled as such; it will not match Chess.com's.
- Phase: endgame when combined non-pawn material (Q=9,R=5,B/N=3, both
  sides) is <= 26; otherwise opening through move 10, else middlegame.
- Conversion: games where the player's eval reached >= +2.00 at any
  point (after either side's move); save: reached <= -2.00. The rate
  reported is the eventual score% in those games.
"""
from __future__ import annotations

import io
import math
import re
import sqlite3
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Callable, Protocol
from zoneinfo import ZoneInfo

from .metrics import DAYPARTS, daypart
from .models import Game

CP_CAP = 1000
BLUNDER_PP = 20.0
MISTAKE_PP = 10.0
INACCURACY_PP = 5.0
CONVERSION_CP = 200
ENDGAME_MATERIAL = 26
OPENING_LAST_MOVE = 10

_CLK_RE = re.compile(r"\[%clk\s+(\d+):(\d{2}):(\d{2}(?:\.\d+)?)\]")


@dataclass(frozen=True)
class EvalScore:
    """Engine score from White's perspective. Exactly one field is set,
    except terminal positions, which use cp = +/-10000 (mate delivered)
    or 0 (draw) with mate=None."""

    cp: int | None = None
    mate: int | None = None  # moves to mate; negative = White gets mated
    best_move_uci: str | None = None  # engine's best move for side to move

    def cp_capped(self) -> int:
        if self.mate is not None:
            return CP_CAP if self.mate > 0 else -CP_CAP
        return max(-CP_CAP, min(CP_CAP, self.cp or 0))

    def for_color(self, color: str) -> "EvalScore":
        if color == "white":
            return self
        return EvalScore(
            cp=None if self.cp is None else -self.cp,
            mate=None if self.mate is None else -self.mate,
            best_move_uci=self.best_move_uci,
        )


def win_pct(score: EvalScore) -> float:
    """Lichess win% for the side `score` is expressed from."""
    if score.mate is not None:
        return 100.0 if score.mate > 0 else 0.0
    cp = score.cp or 0
    if cp >= 10000:
        return 100.0
    if cp <= -10000:
        return 0.0
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def classify(win_loss_pp: float) -> str:
    if win_loss_pp >= BLUNDER_PP:
        return "blunder"
    if win_loss_pp >= MISTAKE_PP:
        return "mistake"
    if win_loss_pp >= INACCURACY_PP:
        return "inaccuracy"
    return "good"


def move_accuracy(win_loss_pp: float) -> float:
    acc = 103.1668 * math.exp(-0.04354 * max(0.0, win_loss_pp)) - 3.1669
    return max(0.0, min(100.0, acc))


def phase_of(board, move_number: int) -> str:
    """board is a python-chess Board (duck-typed to keep imports lazy)."""
    values = {2: 3, 3: 3, 4: 5, 5: 9}  # KNIGHT, BISHOP, ROOK, QUEEN
    material = sum(
        values[pt] * len(board.pieces(pt, color))
        for pt in values
        for color in (True, False)
    )
    if material <= ENDGAME_MATERIAL:
        return "endgame"
    if move_number <= OPENING_LAST_MOVE:
        return "opening"
    return "middlegame"


def clock_bucket(clock_s: float | None) -> str | None:
    if clock_s is None:
        return None
    if clock_s < 10:
        return "<10s"
    if clock_s < 30:
        return "10-30s"
    if clock_s < 60:
        return "30-60s"
    if clock_s < 180:
        return "1-3min"
    return "3min+"


CLOCK_BUCKETS = ["<10s", "10-30s", "30-60s", "1-3min", "3min+"]


def parse_clock(comment: str) -> float | None:
    m = _CLK_RE.search(comment or "")
    if not m:
        return None
    h, mnt, s = m.groups()
    return int(h) * 3600 + int(mnt) * 60 + float(s)


def increment_seconds(time_control: str | None) -> float:
    if time_control and "+" in time_control:
        try:
            return float(time_control.rsplit("+", 1)[1])
        except ValueError:
            return 0.0
    return 0.0


class Evaluator(Protocol):
    name: str

    def evaluate(self, fen: str) -> EvalScore: ...


class EvalCache:
    """SQLite cache: (fen, settings) -> score. Settings must capture
    everything that changes the eval: engine identity + nodes/depth."""

    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(self.path)
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS evals ("
            "fen TEXT NOT NULL, settings TEXT NOT NULL, cp INTEGER, "
            "mate INTEGER, best_move TEXT, PRIMARY KEY (fen, settings))"
        )
        # Pre-v0.3 caches lack best_move; add it (old rows keep NULL and
        # are re-evaluated on demand when a best move is needed).
        cols = {row[1] for row in
                self.db.execute("PRAGMA table_info(evals)")}
        if "best_move" not in cols:
            self.db.execute("ALTER TABLE evals ADD COLUMN best_move TEXT")
        self.db.commit()
        self.hits = 0
        self.misses = 0

    def get(self, fen: str, settings: str) -> EvalScore | None:
        row = self.db.execute(
            "SELECT cp, mate, best_move FROM evals "
            "WHERE fen=? AND settings=?",
            (fen, settings),
        ).fetchone()
        if row is None:
            self.misses += 1
            return None
        self.hits += 1
        return EvalScore(cp=row[0], mate=row[1], best_move_uci=row[2])

    def put(self, fen: str, settings: str, score: EvalScore) -> None:
        self.db.execute(
            "INSERT OR REPLACE INTO evals VALUES (?,?,?,?,?)",
            (fen, settings, score.cp, score.mate, score.best_move_uci),
        )

    def commit(self) -> None:
        self.db.commit()

    def close(self) -> None:
        self.db.commit()
        self.db.close()

    @property
    def hit_rate(self) -> float | None:
        total = self.hits + self.misses
        return round(100 * self.hits / total, 1) if total else None


class StockfishEvaluator:
    """UCI Stockfish via python-chess. Raises ImportError with install
    guidance if python-chess is missing; FileNotFoundError if the
    binary is missing."""

    def __init__(
        self,
        path: str = "stockfish",
        nodes: int | None = 50000,
        depth: int | None = None,
        threads: int = 2,
        hash_mb: int = 128,
    ):
        try:
            import chess
            import chess.engine
        except ImportError as e:
            raise ImportError(
                'engine analysis needs python-chess — install with: '
                'pip install "blunder-atlas[engine]"'
            ) from e
        self._chess = chess
        self._engine_mod = chess.engine
        self.nodes = nodes
        self.depth = depth
        try:
            self.engine = chess.engine.SimpleEngine.popen_uci(path)
        except FileNotFoundError as e:
            raise FileNotFoundError(
                f"Stockfish binary not found at {path!r}. Install it "
                "(apt install stockfish / brew install stockfish / "
                "stockfishchess.org/download) or pass --stockfish PATH."
            ) from e
        options = {}
        if threads:
            options["Threads"] = threads
        if hash_mb:
            options["Hash"] = hash_mb
        if options:
            self.engine.configure(options)
        self.name = self.engine.id.get("name", "Stockfish")

    @property
    def settings_key(self) -> str:
        limit = f"depth={self.depth}" if self.depth else f"nodes={self.nodes}"
        return f"{self.name};{limit}"

    def evaluate(self, fen: str) -> EvalScore:
        board = self._chess.Board(fen)
        limit = self._engine_mod.Limit(
            nodes=self.nodes if not self.depth else None, depth=self.depth
        )
        info = self.engine.analyse(board, limit)
        score = info["score"].white()
        pv = info.get("pv") or []
        best = pv[0].uci() if pv else None
        if score.is_mate():
            return EvalScore(mate=score.mate(), best_move_uci=best)
        return EvalScore(cp=score.score(), best_move_uci=best)

    def close(self) -> None:
        self.engine.quit()


@dataclass
class MoveRecord:
    game_id: str
    move_number: int
    san: str
    color: str
    phase: str
    eval_before_cp: int  # player perspective, capped
    eval_after_cp: int
    mate_before: int | None
    mate_after: int | None
    win_before: float
    win_after: float
    win_loss_pp: float
    cp_loss: int
    classification: str
    clock_s: float | None
    time_spent_s: float | None
    opening: str | None
    time_class: str | None
    daypart: str | None
    result: str
    fen_before: str
    fen_after: str = ""
    best_move_uci: str | None = None
    best_move_san: str | None = None
    opp_best_uci: str | None = None
    opp_best_san: str | None = None
    opp_played_san: str | None = None

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class GameEngineSummary:
    game_id: str
    result: str
    color: str
    moves: int
    acpl: float | None
    accuracy_est: float | None
    blunders: int
    reached_winning: bool
    reached_losing: bool


def _terminal_score(board) -> EvalScore | None:
    """Score for a finished position, White perspective, or None."""
    if board.is_checkmate():
        # Side to move is mated.
        return EvalScore(cp=-10000 if board.turn else 10000)
    if board.is_stalemate() or board.is_insufficient_material() \
            or board.is_seventyfive_moves() or board.is_fivefold_repetition():
        return EvalScore(cp=0)
    return None


def analyze_game(
    game: Game,
    evaluator: Evaluator,
    cache: EvalCache | None,
    settings_key: str,
    tz: ZoneInfo,
) -> tuple[list[MoveRecord], GameEngineSummary | None, str | None]:
    """Returns (player move records, per-game summary, skip reason)."""
    try:
        import chess
        import chess.pgn
    except ImportError as e:
        raise ImportError(
            'engine analysis needs python-chess — install with: '
            'pip install "blunder-atlas[engine]"'
        ) from e
    if not game.pgn:
        return [], None, f"no PGN movetext for game {game.game_id or '?'}"
    parsed = chess.pgn.read_game(io.StringIO(game.pgn))
    if parsed is None:
        return [], None, f"unparseable PGN for game {game.game_id or '?'}"
    if parsed.errors:
        return [], None, (
            f"PGN legality errors in game {game.game_id or '?'}: "
            + "; ".join(str(e) for e in parsed.errors[:3])
        )

    player_white = game.color == "white"
    local_daypart = (
        daypart(game.end_time.astimezone(tz).hour) if game.end_time else None
    )
    increment = increment_seconds(game.time_control)

    def evaluate(board) -> EvalScore:
        terminal = _terminal_score(board)
        if terminal is not None:
            return terminal
        fen = board.fen()
        if cache is not None:
            cached = cache.get(fen, settings_key)
            if cached is not None:
                return cached
        score = evaluator.evaluate(fen)
        if cache is not None:
            cache.put(fen, settings_key, score)
        return score

    board = parsed.board()
    prev_score = evaluate(board)
    player_evals_cp = [prev_score.for_color(game.color).cp_capped()]
    records: list[MoveRecord] = []
    prev_own_clock: float | None = None
    plies = []
    node = parsed
    while node.variations:
        node = node.variation(0)
        plies.append(node)
    for ply_index, node in enumerate(plies):
        move = node.move
        mover_white = board.turn
        san = board.san(move)
        fen_before = board.fen()
        move_number = board.fullmove_number
        phase = phase_of(board, move_number)
        board.push(move)
        fen_after = board.fen()
        score = evaluate(board)
        player_evals_cp.append(score.for_color(game.color).cp_capped())
        if mover_white == player_white:
            before = prev_score.for_color(game.color)
            after = score.for_color(game.color)
            win_before, win_after = win_pct(before), win_pct(after)
            win_loss = max(0.0, win_before - win_after)
            # python-chess >=2: node.clock(); 1.x: node.comment text.
            clock_s = node.clock() if hasattr(node, "clock") else None
            if clock_s is None:
                comments = getattr(node, "comments", None) or [
                    getattr(node, "comment", "")]
                clock_s = parse_clock(" ".join(comments))
            time_spent = None
            if clock_s is not None and prev_own_clock is not None:
                spent = prev_own_clock - clock_s + increment
                time_spent = round(spent, 1) if spent >= 0 else None
            if clock_s is not None:
                prev_own_clock = clock_s
            def _san_of(uci, fen):
                if not uci:
                    return None
                b = chess.Board(fen)
                return b.san(chess.Move.from_uci(uci))

            opp_played_san = None
            if ply_index + 1 < len(plies):
                opp_board = chess.Board(fen_after)
                opp_played_san = opp_board.san(plies[ply_index + 1].move)
            records.append(MoveRecord(
                game_id=game.game_id,
                move_number=move_number,
                san=san,
                color=game.color,
                phase=phase,
                eval_before_cp=before.cp_capped(),
                eval_after_cp=after.cp_capped(),
                mate_before=before.mate,
                mate_after=after.mate,
                win_before=round(win_before, 1),
                win_after=round(win_after, 1),
                win_loss_pp=round(win_loss, 2),
                cp_loss=max(0, before.cp_capped() - after.cp_capped()),
                classification=classify(win_loss),
                clock_s=clock_s,
                time_spent_s=time_spent,
                opening=game.opening,
                time_class=game.time_class,
                daypart=local_daypart,
                result=game.result,
                fen_before=fen_before,
                fen_after=fen_after,
                best_move_uci=prev_score.best_move_uci,
                best_move_san=_san_of(prev_score.best_move_uci, fen_before),
                opp_best_uci=score.best_move_uci,
                opp_best_san=_san_of(score.best_move_uci, fen_after),
                opp_played_san=opp_played_san,
            ))
        prev_score = score

    summary = GameEngineSummary(
        game_id=game.game_id,
        result=game.result,
        color=game.color,
        moves=len(records),
        acpl=round(sum(r.cp_loss for r in records) / len(records), 1)
        if records else None,
        accuracy_est=round(
            sum(move_accuracy(r.win_loss_pp) for r in records) / len(records), 1
        ) if records else None,
        blunders=sum(r.classification == "blunder" for r in records),
        reached_winning=max(player_evals_cp) >= CONVERSION_CP,
        reached_losing=min(player_evals_cp) <= -CONVERSION_CP,
    )
    return records, summary, None


def _aggregate(label: str, records: list[MoveRecord]) -> dict:
    n = len(records)
    counts = {c: sum(r.classification == c for r in records)
              for c in ("blunder", "mistake", "inaccuracy", "good")}
    return {
        "label": label,
        "moves": n,
        "games": len({r.game_id for r in records}),
        "acpl": round(sum(r.cp_loss for r in records) / n, 1) if n else None,
        "mean_win_loss_pp": round(
            sum(r.win_loss_pp for r in records) / n, 2) if n else None,
        "accuracy_est": round(
            sum(move_accuracy(r.win_loss_pp) for r in records) / n, 1
        ) if n else None,
        **counts,
        "blunders_per_100": round(100 * counts["blunder"] / n, 1) if n else None,
        "blunder_mistake_per_100": round(
            100 * (counts["blunder"] + counts["mistake"]) / n, 1) if n else None,
        "small_sample": n < 100,
    }


def _group(records, key_fn, order=None, min_moves=0):
    groups: dict[str, list[MoveRecord]] = defaultdict(list)
    for r in records:
        key = key_fn(r)
        if key is not None:
            groups[str(key)].append(r)
    labels = order if order is not None else sorted(
        groups, key=lambda k: -len(groups[k]))
    return [
        _aggregate(k, groups[k]) for k in labels
        if k in groups and len(groups[k]) >= min_moves
    ]


def analyze_games(
    games: list[Game],
    evaluator: Evaluator,
    cache: EvalCache | None = None,
    settings_key: str = "stub",
    tz_name: str = "America/Los_Angeles",
    min_opening_moves: int = 100,
    progress: Callable[[int, int, Game], None] | None = None,
    motifs: bool = False,
    motif_threshold_pp: float = 10.0,
) -> dict:
    tz = ZoneInfo(tz_name)
    all_records: list[MoveRecord] = []
    summaries: list[GameEngineSummary] = []
    skipped: list[str] = []
    for i, game in enumerate(games, start=1):
        records, summary, reason = analyze_game(
            game, evaluator, cache, settings_key, tz)
        if reason:
            skipped.append(reason)
        else:
            all_records.extend(records)
            if summary is not None:
                summaries.append(summary)
        if cache is not None and i % 10 == 0:
            cache.commit()
        if progress is not None:
            progress(i, len(games), game)
    if cache is not None:
        cache.commit()

    def rate(flag: str) -> dict:
        subset = [s for s in summaries if getattr(s, flag)]
        points = sum({"W": 1.0, "D": 0.5, "L": 0.0}[s.result] for s in subset)
        return {
            "games": len(subset),
            "score_pct": round(100 * points / len(subset), 1) if subset else None,
            "wins": sum(s.result == "W" for s in subset),
            "draws": sum(s.result == "D" for s in subset),
            "losses": sum(s.result == "L" for s in subset),
        }

    worst = sorted(all_records, key=lambda r: -r.win_loss_pp)[:20]
    worst_entries = [r.to_dict() for r in worst]
    motif_summary = None
    if motifs:
        from .motifs import (classify_records, ensure_best_moves,
                             summarize_motifs)

        candidates = [r for r in all_records
                      if r.win_loss_pp >= motif_threshold_pp]
        stage_cache = ensure_best_moves(candidates, evaluator, cache,
                                        settings_key)
        classified = classify_records(all_records,
                                      threshold_pp=motif_threshold_pp)
        motif_summary = summarize_motifs(classified, len(all_records),
                                         threshold_pp=motif_threshold_pp)
        motif_summary["best_move_cache"] = stage_cache
        motif_summary["moves"] = classified
        by_key = {(c["game_id"], c["move_number"], c["color"]): c
                  for c in classified}
        for entry in worst_entries:
            match = by_key.get((entry["game_id"], entry["move_number"],
                                entry["color"]))
            if match:
                entry["primary_motif"] = match["primary_motif"]
                entry["primary_direction"] = match["primary_direction"]
    return {
        "timezone": tz_name,
        "engine": getattr(evaluator, "name", "unknown"),
        "settings": settings_key,
        "games_analyzed": len(summaries),
        "games_skipped": len(skipped),
        "skipped": skipped,
        "player_moves": len(all_records),
        "cache": {
            "hits": cache.hits if cache else 0,
            "misses": cache.misses if cache else 0,
            "hit_rate_pct": cache.hit_rate if cache else None,
        },
        "thresholds_pp": {
            "blunder": BLUNDER_PP, "mistake": MISTAKE_PP,
            "inaccuracy": INACCURACY_PP,
        },
        "sections": {
            "overall": [_aggregate("all moves", all_records)],
            "by_color": _group(all_records, lambda r: r.color,
                               order=["white", "black"]),
            "by_phase": _group(all_records, lambda r: r.phase,
                               order=["opening", "middlegame", "endgame"]),
            "by_time_class": _group(all_records, lambda r: r.time_class),
            "by_daypart": _group(all_records, lambda r: r.daypart,
                                 order=DAYPARTS),
            "by_clock": _group(all_records,
                               lambda r: clock_bucket(r.clock_s),
                               order=CLOCK_BUCKETS),
            "by_opening": _group(all_records, lambda r: r.opening,
                                 min_moves=min_opening_moves),
        },
        "conversion": rate("reached_winning"),
        "save": rate("reached_losing"),
        "worst_blunders": worst_entries,
        **({"motifs": motif_summary} if motif_summary is not None else {}),
    }
