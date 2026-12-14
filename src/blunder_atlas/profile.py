"""Profile database — the personal space's memory.

One local SQLite file (default ``data/blunder-atlas.db``, gitignored)
holding everything systematically: profiles, deduplicated games from
every source, dated analysis snapshots (so progress is a time series),
drills with spaced-repetition state, and coaching plans. No
credentials are ever stored — public usernames only. Everything can be
exported to JSON and re-imported; your training history leaves with
you.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .models import Game

SCHEMA_VERSION = 1
DEFAULT_DB = "data/blunder-atlas.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS profiles (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,          -- casefolded key
    display_name TEXT NOT NULL,
    sources TEXT NOT NULL DEFAULT '[]',     -- JSON list, e.g. ["chesscom"]
    created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id),
    source TEXT NOT NULL,
    game_id TEXT NOT NULL,
    end_time TEXT, color TEXT NOT NULL, result TEXT NOT NULL,
    opponent TEXT NOT NULL,
    player_rating INTEGER, opponent_rating INTEGER,
    time_class TEXT, time_control TEXT,
    opening TEXT, eco TEXT, termination TEXT,
    move_count INTEGER,
    player_accuracy REAL, opponent_accuracy REAL,
    pgn TEXT,
    UNIQUE(profile_id, source, game_id));
CREATE TABLE IF NOT EXISTS snapshots (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id),
    kind TEXT NOT NULL,                     -- layer0 | engine | motifs
    created_at TEXT NOT NULL,
    label TEXT,
    period_start TEXT, period_end TEXT,
    games_count INTEGER,
    payload TEXT NOT NULL);                 -- JSON summary
CREATE TABLE IF NOT EXISTS drills (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id),
    drill_id TEXT NOT NULL,
    payload TEXT NOT NULL,                  -- JSON drill
    srs TEXT NOT NULL DEFAULT '{}',         -- JSON spaced-repetition state
    updated_at TEXT NOT NULL,
    UNIQUE(profile_id, drill_id));
CREATE TABLE IF NOT EXISTS plans (
    id INTEGER PRIMARY KEY,
    profile_id INTEGER NOT NULL REFERENCES profiles(id),
    created_at TEXT NOT NULL,
    payload TEXT NOT NULL);                 -- JSON coaching plan
"""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _game_key(game: Game) -> str:
    """Stable id; PGN imports without one get a content hash."""
    if game.game_id:
        return game.game_id
    seed = "|".join(str(x or "") for x in (
        game.end_time, game.color, game.opponent, game.result,
        (game.pgn or "")[:500]))
    return "hash:" + hashlib.sha1(seed.encode()).hexdigest()


class ProfileDB:
    def __init__(self, path: str | Path = DEFAULT_DB):
        self.path = Path(path)
        if str(path) != ":memory:":
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(str(path))
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.executescript(_SCHEMA)  # idempotent migration
        self.conn.execute(
            "INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', ?)",
            (str(SCHEMA_VERSION),))
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def __enter__(self) -> "ProfileDB":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    # -- profiles ------------------------------------------------------
    def ensure_profile(self, username: str,
                       source: str | None = None) -> int:
        key = username.casefold()
        row = self.conn.execute(
            "SELECT id, sources FROM profiles WHERE username = ?",
            (key,)).fetchone()
        if row is None:
            cur = self.conn.execute(
                "INSERT INTO profiles(username, display_name, sources,"
                " created_at) VALUES (?, ?, ?, ?)",
                (key, username,
                 json.dumps([source] if source else []), _now()))
            self.conn.commit()
            return int(cur.lastrowid)
        if source:
            sources = json.loads(row["sources"])
            if source not in sources:
                sources.append(source)
                self.conn.execute(
                    "UPDATE profiles SET sources = ? WHERE id = ?",
                    (json.dumps(sources), row["id"]))
                self.conn.commit()
        return int(row["id"])

    def profile(self, username: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM profiles WHERE username = ?",
            (username.casefold(),)).fetchone()
        if row is None:
            return None
        out = dict(row)
        out["sources"] = json.loads(out["sources"])
        return out

    # -- games ---------------------------------------------------------
    def upsert_games(self, profile_id: int,
                     games: list[Game]) -> tuple[int, int]:
        """Insert new games, refresh existing ones. Returns (new, total)."""
        before = self.conn.execute(
            "SELECT COUNT(*) c FROM games WHERE profile_id = ?",
            (profile_id,)).fetchone()["c"]
        self.conn.executemany(
            """INSERT INTO games(profile_id, source, game_id, end_time,
                   color, result, opponent, player_rating, opponent_rating,
                   time_class, time_control, opening, eco, termination,
                   move_count, player_accuracy, opponent_accuracy, pgn)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
               ON CONFLICT(profile_id, source, game_id) DO UPDATE SET
                   end_time=excluded.end_time, result=excluded.result,
                   player_rating=excluded.player_rating,
                   opponent_rating=excluded.opponent_rating,
                   opening=excluded.opening, eco=excluded.eco,
                   termination=excluded.termination,
                   move_count=excluded.move_count,
                   player_accuracy=excluded.player_accuracy,
                   opponent_accuracy=excluded.opponent_accuracy,
                   pgn=COALESCE(excluded.pgn, games.pgn)""",
            [(profile_id, g.source, _game_key(g),
              g.end_time.isoformat() if g.end_time else None,
              g.color, g.result, g.opponent, g.player_rating,
              g.opponent_rating, g.time_class, g.time_control, g.opening,
              g.eco, g.termination, g.move_count, g.player_accuracy,
              g.opponent_accuracy, g.pgn) for g in games])
        self.conn.commit()
        total = self.conn.execute(
            "SELECT COUNT(*) c FROM games WHERE profile_id = ?",
            (profile_id,)).fetchone()["c"]
        return total - before, total

    def games(self, profile_id: int) -> list[Game]:
        rows = self.conn.execute(
            "SELECT * FROM games WHERE profile_id = ?"
            " ORDER BY end_time IS NULL, end_time", (profile_id,)).fetchall()
        return [Game(
            source=r["source"], game_id=r["game_id"],
            end_time=(datetime.fromisoformat(r["end_time"])
                      if r["end_time"] else None),
            color=r["color"], result=r["result"], opponent=r["opponent"],
            player_rating=r["player_rating"],
            opponent_rating=r["opponent_rating"],
            time_class=r["time_class"], time_control=r["time_control"],
            opening=r["opening"], eco=r["eco"],
            termination=r["termination"], move_count=r["move_count"],
            player_accuracy=r["player_accuracy"],
            opponent_accuracy=r["opponent_accuracy"], pgn=r["pgn"],
        ) for r in rows]

    def ratings_by_time_class(self, profile_id: int) -> dict[str, dict]:
        """Latest known rating per time class, from stored games."""
        out: dict[str, dict] = {}
        for g in self.games(profile_id):  # oldest first; later wins
            if g.time_class and g.player_rating is not None:
                out[g.time_class] = {
                    "rating": g.player_rating,
                    "as_of": g.end_time.date().isoformat()
                    if g.end_time else None,
                    "source": g.source,
                }
        return out

    # -- snapshots -----------------------------------------------------
    def add_snapshot(self, profile_id: int, kind: str, payload: dict,
                     label: str | None = None,
                     created_at: str | None = None) -> int:
        games_count = payload.get("games") or payload.get("games_analyzed")
        cur = self.conn.execute(
            "INSERT INTO snapshots(profile_id, kind, created_at, label,"
            " period_start, period_end, games_count, payload)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (profile_id, kind, created_at or _now(), label,
             payload.get("period_start"), payload.get("period_end"),
             games_count, json.dumps(payload)))
        self.conn.commit()
        return int(cur.lastrowid)

    def snapshots(self, profile_id: int,
                  kind: str | None = None) -> list[dict]:
        sql = "SELECT * FROM snapshots WHERE profile_id = ?"
        args: list[Any] = [profile_id]
        if kind:
            sql += " AND kind = ?"
            args.append(kind)
        rows = self.conn.execute(
            sql + " ORDER BY created_at, id", args).fetchall()
        return [{**dict(r), "payload": json.loads(r["payload"])}
                for r in rows]

    def latest_snapshot(self, profile_id: int,
                        kinds: tuple[str, ...]) -> dict | None:
        rows = [s for s in self.snapshots(profile_id)
                if s["kind"] in kinds]
        return rows[-1] if rows else None

    # -- drills --------------------------------------------------------
    def save_drills(self, profile_id: int, drills: list[dict],
                    state: dict | None = None) -> int:
        state = state or {}
        self.conn.executemany(
            """INSERT INTO drills(profile_id, drill_id, payload, srs,
                   updated_at) VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(profile_id, drill_id) DO UPDATE SET
                   payload=excluded.payload, srs=excluded.srs,
                   updated_at=excluded.updated_at""",
            [(profile_id, d["id"], json.dumps(d),
              json.dumps(state.get(d["id"], {})), _now()) for d in drills])
        self.conn.commit()
        return len(drills)

    def drills(self, profile_id: int) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM drills WHERE profile_id = ? ORDER BY id",
            (profile_id,)).fetchall()
        return [{**json.loads(r["payload"]),
                 "srs": json.loads(r["srs"])} for r in rows]

    # -- plans ---------------------------------------------------------
    def save_plan(self, profile_id: int, plan: dict,
                  created_at: str | None = None) -> int:
        cur = self.conn.execute(
            "INSERT INTO plans(profile_id, created_at, payload)"
            " VALUES (?, ?, ?)",
            (profile_id, created_at or _now(), json.dumps(plan)))
        self.conn.commit()
        return int(cur.lastrowid)

    def latest_plan(self, profile_id: int) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM plans WHERE profile_id = ?"
            " ORDER BY created_at DESC, id DESC LIMIT 1",
            (profile_id,)).fetchone()
        if row is None:
            return None
        return {"created_at": row["created_at"],
                **json.loads(row["payload"])}

    # -- export / import ----------------------------------------------
    def export_profile(self, username: str) -> dict:
        prof = self.profile(username)
        if prof is None:
            raise KeyError(f"no profile for {username!r}")
        pid = prof["id"]
        game_rows = self.conn.execute(
            "SELECT source, game_id, end_time, color, result, opponent,"
            " player_rating, opponent_rating, time_class, time_control,"
            " opening, eco, termination, move_count, player_accuracy,"
            " opponent_accuracy FROM games WHERE profile_id = ?"
            " ORDER BY end_time IS NULL, end_time", (pid,)).fetchall()
        return {
            "schema": "blunder-atlas-export",
            "schema_version": SCHEMA_VERSION,
            "exported_at": _now(),
            "profile": {"username": prof["display_name"],
                        "sources": prof["sources"],
                        "created_at": prof["created_at"]},
            "games": [dict(r) for r in game_rows],
            "snapshots": [
                {k: s[k] for k in ("kind", "created_at", "label",
                                   "period_start", "period_end",
                                   "games_count")}
                | {"payload": s["payload"]}
                for s in self.snapshots(pid)],
            "drills": self.drills(pid),
            "plans": [
                {"created_at": r["created_at"],
                 "payload": json.loads(r["payload"])}
                for r in self.conn.execute(
                    "SELECT * FROM plans WHERE profile_id = ?"
                    " ORDER BY created_at, id", (pid,))],
            "note": ("PGN text is not included in the export; game "
                     "metadata, snapshots, drills and plans are. "
                     "No credentials are ever stored."),
        }

    def import_profile(self, data: dict) -> int:
        """Restore an export_profile() payload. Idempotent-ish: games
        and drills dedupe; snapshots/plans are appended."""
        if data.get("schema") != "blunder-atlas-export":
            raise ValueError("not a blunder-atlas export")
        prof = data["profile"]
        pid = self.ensure_profile(prof["username"])
        for source in prof.get("sources") or []:
            self.ensure_profile(prof["username"], source=source)
        self.upsert_games(pid, [Game(
            source=g["source"], game_id=g["game_id"],
            end_time=(datetime.fromisoformat(g["end_time"])
                      if g.get("end_time") else None),
            color=g["color"], result=g["result"], opponent=g["opponent"],
            player_rating=g.get("player_rating"),
            opponent_rating=g.get("opponent_rating"),
            time_class=g.get("time_class"),
            time_control=g.get("time_control"),
            opening=g.get("opening"), eco=g.get("eco"),
            termination=g.get("termination"),
            move_count=g.get("move_count"),
            player_accuracy=g.get("player_accuracy"),
            opponent_accuracy=g.get("opponent_accuracy"),
        ) for g in data.get("games") or []])
        for s in data.get("snapshots") or []:
            self.add_snapshot(pid, s["kind"], s["payload"],
                              label=s.get("label"),
                              created_at=s.get("created_at"))
        drills = data.get("drills") or []
        self.save_drills(pid, drills,
                         state={d["id"]: d.get("srs") or {}
                                for d in drills})
        for p in data.get("plans") or []:
            self.save_plan(pid, p["payload"],
                           created_at=p.get("created_at"))
        return pid


# --- progress: snapshot metrics + deltas -------------------------------

def snapshot_metrics(snapshot: dict) -> dict[str, dict]:
    """Flatten one snapshot into comparable headline metrics.

    Returns {metric: {value, n, unit}} — only what the payload actually
    contains; missing layers stay missing, never invented."""
    payload = snapshot["payload"]
    kind = snapshot["kind"]
    out: dict[str, dict] = {}
    sections = payload.get("sections") or {}
    if kind == "layer0" and sections.get("overall"):
        o = sections["overall"][0]
        out["score_pct"] = {"value": o["score_pct"], "n": o["n"],
                            "unit": "%"}
        if o.get("residual_pp") is not None:
            out["elo_residual_pp"] = {"value": o["residual_pp"],
                                      "n": o["n"], "unit": "pp"}
    if kind in ("engine", "motifs") and sections.get("overall"):
        o = sections["overall"][0]
        out["acpl"] = {"value": o["acpl"], "n": o["moves"], "unit": "cp"}
        out["blunders_per_100"] = {"value": o["blunders_per_100"],
                                   "n": o["moves"], "unit": "/100 moves"}
        out["accuracy_est"] = {"value": o["accuracy_est"],
                               "n": o["moves"], "unit": "%"}
        for name in ("conversion", "save"):
            block = payload.get(name) or {}
            if block.get("games"):
                out[f"{name}_pct"] = {"value": block["score_pct"],
                                      "n": block["games"], "unit": "%"}
    motifs = payload.get("motifs") or {}
    for direction in ("allowed", "missed"):
        for row in motifs.get(direction) or []:
            if row["motif"] == "other":
                continue
            out[f"{direction}_{row['motif']}_per_100"] = {
                "value": row["per_100_moves"],
                "n": motifs.get("total_player_moves"),
                "unit": "/100 moves",
            }
    return out


# Lower is better for these; everything else, higher is better.
_LOWER_BETTER = ("acpl", "blunders_per_100")


def _is_lower_better(metric: str) -> bool:
    return metric in _LOWER_BETTER or metric.endswith("_per_100")


def progress_rows(snapshots: list[dict]) -> list[dict]:
    """Latest value per metric vs the previous snapshot carrying it."""
    history: dict[str, list[tuple[dict, dict]]] = {}
    for snap in snapshots:  # oldest first
        for metric, m in snapshot_metrics(snap).items():
            history.setdefault(metric, []).append((snap, m))
    rows = []
    for metric, entries in history.items():
        snap, latest = entries[-1]
        row = {
            "metric": metric,
            "latest": latest["value"],
            "n": latest["n"],
            "unit": latest["unit"],
            "as_of": snap["created_at"][:10],
            "previous": None,
            "delta": None,
            "direction": None,
        }
        if len(entries) >= 2:
            prev = entries[-2][1]["value"]
            delta = round(latest["value"] - prev, 2)
            row["previous"] = prev
            row["delta"] = delta
            if delta == 0:
                row["direction"] = "flat"
            else:
                improved = delta < 0 if _is_lower_better(metric) \
                    else delta > 0
                row["direction"] = "improved" if improved else "worse"
        rows.append(row)
    order = ["score_pct", "elo_residual_pp", "acpl", "blunders_per_100",
             "accuracy_est", "conversion_pct", "save_pct"]
    rows.sort(key=lambda r: (order.index(r["metric"])
                             if r["metric"] in order else len(order),
                             r["metric"]))
    return rows
