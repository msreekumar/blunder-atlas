from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .chesscom import fetch_games
from .metrics import analyze
from .models import Game
from .pgn import games_from_pgn_file
from .report import render_html


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="blunder-atlas")
    sub = p.add_subparsers(dest="command", required=True)
    a = sub.add_parser("analyze", help="Layer-0 metadata analysis + HTML report")
    a.add_argument("--username", help="Chess.com username (public API)")
    a.add_argument("--months", type=int, default=None,
                   help="most recent N monthly archives (default: all)")
    a.add_argument("--pgn", action="append", default=[],
                   help="PGN file to include (repeatable)")
    a.add_argument("--player", help="player name for PGN matching "
                                     "(default: --username)")
    a.add_argument("--tz", default="America/Los_Angeles")
    a.add_argument("--min-opening", type=int, default=20)
    a.add_argument("--cache-dir", default="data/cache")
    a.add_argument("--refresh", action="store_true",
                   help="ignore the local API cache")
    a.add_argument("--out", default="reports/report.html")
    e = sub.add_parser("engine", help="Layer-1 Stockfish analysis (needs [engine] extra + Stockfish binary)")
    e.add_argument("--username", help="Chess.com username (public API)")
    e.add_argument("--months", type=int, default=None,
                   help="most recent N monthly archives (default: all)")
    e.add_argument("--pgn", action="append", default=[],
                   help="PGN file to include (repeatable)")
    e.add_argument("--player", help="player name for PGN matching "
                                     "(default: --username)")
    e.add_argument("--time-class", help="only this time class (rapid/blitz/bullet/...)")
    e.add_argument("--max-games", type=int, default=None,
                   help="analyze only the most recent N games after filtering")
    e.add_argument("--nodes", type=int, default=50000,
                   help="Stockfish node limit per position (default 50000)")
    e.add_argument("--depth", type=int, default=None,
                   help="use a depth limit instead of nodes")
    e.add_argument("--threads", type=int, default=2)
    e.add_argument("--hash-mb", type=int, default=128)
    e.add_argument("--stockfish", default="stockfish",
                   help="path to the Stockfish binary (default: on PATH)")
    e.add_argument("--tz", default="America/Los_Angeles")
    e.add_argument("--min-opening-moves", type=int, default=100)
    e.add_argument("--cache-dir", default="data/cache")
    e.add_argument("--refresh", action="store_true",
                   help="ignore the local Chess.com API cache")
    e.add_argument("--out", default="reports/engine.html")
    e.add_argument("--motifs", action="store_true",
                   help="classify mistake/blunder motifs (missed vs allowed "
                        "tactics) and add them to the report")
    e.add_argument("--motif-threshold", type=float, default=10.0,
                   help="win%% loss threshold for motif classification "
                        "(default 10 = mistake and above)")
    e.add_argument("--drills", metavar="PATH",
                   help="also write a drill page (implies --motifs), "
                        "e.g. reports/drills.html")
    e.add_argument("--drill-count", type=int, default=20,
                   help="number of drills to generate (default 20)")
    e.add_argument("--drill-state", default="data/drills-state.json",
                   help="spaced-repetition state file "
                        "(default data/drills-state.json)")
    d = sub.add_parser(
        "drills",
        help="generate drills from an existing motif JSON report")
    d.add_argument("--from", dest="from_json", required=True,
                   help="engine report JSON with motifs.moves, e.g. "
                        "reports/engine-motifs-rapid300.json")
    d.add_argument("--count", type=int, default=20,
                   help="number of drills to generate (default 20)")
    d.add_argument("--out", default="reports/drills.html")
    d.add_argument("--state", default="data/drills-state.json",
                   help="spaced-repetition state file "
                        "(default data/drills-state.json)")
    d.add_argument("--due-only", action="store_true",
                   help="only drills due today per the state file "
                        "(new drills count as due)")
    d.add_argument("--db",
                   help="also save drills + SRS state into this "
                        "profile database (needs --player)")
    d.add_argument("--player", help="label for the drill page "
                                     "(default: player in the JSON)")
    sp = sub.add_parser(
        "space",
        help="personal space: import games, snapshot, plan, dashboard")
    sp.add_argument("--username", required=True,
                    help="Chess.com or Lichess username (public API)")
    sp.add_argument("--source", choices=["chesscom", "lichess"],
                    default="chesscom")
    sp.add_argument("--months", type=int, default=12,
                    help="Chess.com: most recent N monthly archives")
    sp.add_argument("--max-games", type=int, default=None,
                    help="Lichess: cap games fetched")
    sp.add_argument("--tz", default="America/Los_Angeles")
    sp.add_argument("--db", default="data/blunder-atlas.db")
    sp.add_argument("--cache-dir", default="data/cache")
    sp.add_argument("--refresh", action="store_true",
                    help="ignore the local API cache")
    sp.add_argument("--out", default="reports/space.html")
    for name, help_text in (
            ("plan", "regenerate the coaching plan from latest snapshots"),
            ("progress", "progress dashboard from stored snapshots"),
            ("export", "export the whole profile to JSON")):
        c = sub.add_parser(name, help=help_text)
        c.add_argument("--username", required=True)
        c.add_argument("--db", default="data/blunder-atlas.db")
        c.add_argument("--out", default={
            "plan": "reports/plan.json",
            "progress": "reports/space.html",
            "export": "reports/export.json"}[name])
    sn = sub.add_parser(
        "snapshot",
        help="store an existing report JSON as a dated snapshot")
    sn.add_argument("--username", required=True)
    sn.add_argument("--kind", choices=["layer0", "engine", "motifs"],
                    required=True)
    sn.add_argument("--from", dest="from_json", required=True)
    sn.add_argument("--label")
    sn.add_argument("--db", default="data/blunder-atlas.db")
    cp = sub.add_parser(
        "compare",
        help="compare two players side by side (public usernames)")
    cp.add_argument("--player", required=True, help="your username")
    cp.add_argument("--vs", required=True, help="the other username")
    cp.add_argument("--source", choices=["chesscom", "lichess"],
                    default="chesscom")
    cp.add_argument("--months", type=int, default=12)
    cp.add_argument("--max-games", type=int, default=None,
                    help="Lichess: cap games fetched per player")
    cp.add_argument("--tz", default="America/Los_Angeles")
    cp.add_argument("--db", default="data/blunder-atlas.db",
                    help="reuse local snapshots when they exist")
    cp.add_argument("--cache-dir", default="data/cache")
    cp.add_argument("--refresh", action="store_true")
    cp.add_argument("--out", default="reports/compare.html")
    ar = sub.add_parser(
        "archetype",
        help="warrior personality from your stored games + snapshots")
    ar.add_argument("--username", required=True)
    ar.add_argument("--db", default="data/blunder-atlas.db")
    ar.add_argument("--tz", default="America/Los_Angeles")
    s = sub.add_parser("serve", help="run the local web app (needs [web] extra)")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8000)
    s.add_argument("--cache-dir", default="data/cache")
    return p


def _serve(args: argparse.Namespace) -> int:
    try:
        import uvicorn

        from .web import create_app
    except ImportError:
        print(
            'error: web app needs the optional dependencies — '
            'install with: pip install "blunder-atlas[web]"',
            file=sys.stderr,
        )
        return 2
    print(f"Blunder Atlas web app: http://{args.host}:{args.port}  (Ctrl+C to stop)")
    uvicorn.run(create_app(cache_dir=args.cache_dir), host=args.host, port=args.port)
    return 0


def _ingest(args) -> tuple[list[Game], list[str], str | None] | None:
    """Shared ingest for analyze/engine. None = usage error (printed)."""
    if not args.username and not args.pgn:
        print("error: give --username and/or --pgn", file=sys.stderr)
        return None
    player = args.player or args.username
    games: list[Game] = []
    skipped: list[str] = []
    if args.username:
        fetched, sk = fetch_games(
            args.username, months=args.months,
            cache_dir=args.cache_dir, refresh=args.refresh,
        )
        games += fetched
        skipped += sk
    for path in args.pgn:
        if not player:
            print("error: --player is required with --pgn", file=sys.stderr)
            return None
        parsed, sk = games_from_pgn_file(path, player)
        games += parsed
        skipped += [f"{path}: {s}" for s in sk]
    seen: set[tuple[str, str]] = set()
    unique: list[Game] = []
    for g in games:
        key = (g.source, g.game_id)
        if g.game_id and key in seen:
            continue
        seen.add(key)
        unique.append(g)
    if not unique:
        print("error: no games matched", file=sys.stderr)
        for s in skipped:
            print(f"  skipped: {s}", file=sys.stderr)
        return None
    return unique, skipped, player


def _write_drills(moves, count, out_path, state_path, player_label,
                  due_only=False, db_path=None) -> int:
    from .drills import (composition, due_drills, load_state,
                         register_drills, render_drills_html, save_state,
                         select_drills, verify_drills)

    drills = select_drills(moves, count=count)
    if not drills:
        print("error: no classified motif moves to build drills from",
              file=sys.stderr)
        return 1
    state = load_state(state_path)
    register_drills(state, drills)
    if due_only:
        drills = due_drills(state, drills)
        if not drills:
            print("no drills due today — nothing written")
            save_state(state_path, state)
            return 0
    try:
        problems = verify_drills(drills)
    except ImportError:
        problems = []  # legality check needs [engine]; page still works
    for problem in problems:
        print(f"warning: {problem}", file=sys.stderr)
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_drills_html(drills, player_label, state),
                   encoding="utf-8")
    save_state(state_path, state)
    if db_path:
        from .profile import ProfileDB
        with ProfileDB(db_path) as db:
            pid = db.ensure_profile(player_label)
            db.save_drills(pid, drills, state=state)
        print(f"drills saved to profile database: {db_path}")
    comp = composition(drills)
    mix = ", ".join(f"{k} {v}" for k, v in
                    comp["by_direction_motif"].items())
    print(f"drills: {comp['total']} from {comp['games']} games · {mix}")
    print(f"drill page: {out}\nsrs state:  {state_path}")
    return 0


def _drills(args) -> int:
    try:
        data = json.loads(Path(args.from_json).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        print(f"error: cannot read {args.from_json}: {e}", file=sys.stderr)
        return 2
    if isinstance(data, list):
        moves = data
    else:
        moves = (data.get("motifs") or {}).get("moves") or data.get("moves")
    if not moves:
        print("error: no motifs.moves in that JSON — run the engine "
              "command with --motifs first", file=sys.stderr)
        return 2
    player = args.player or (data.get("player") if isinstance(data, dict)
                             else None) or "player"
    return _write_drills(moves, args.count, args.out, args.state, player,
                         due_only=args.due_only, db_path=args.db)


def _engine(args) -> int:
    from pathlib import Path as _Path

    try:
        from .engine import EvalCache, StockfishEvaluator, analyze_games
        from .engine_report import render_engine_html
    except ImportError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    ingested = _ingest(args)
    if ingested is None:
        return 2
    games, skipped, player = ingested
    if args.time_class:
        games = [g for g in games if g.time_class == args.time_class]
    if args.max_games:
        games = games[-args.max_games:]
    if not games:
        print("error: no games after filtering", file=sys.stderr)
        return 1
    try:
        evaluator = StockfishEvaluator(
            path=args.stockfish,
            nodes=None if args.depth else args.nodes,
            depth=args.depth,
            threads=args.threads,
            hash_mb=args.hash_mb,
        )
    except (ImportError, FileNotFoundError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    cache = EvalCache(_Path(args.cache_dir) / "engine_evals.sqlite")
    print(f"{evaluator.name} · {evaluator.settings_key} · "
          f"{len(games)} games to analyze")
    try:
        summary = analyze_games(
            games, evaluator, cache=cache,
            settings_key=evaluator.settings_key, tz_name=args.tz,
            min_opening_moves=args.min_opening_moves,
            progress=lambda i, n, g: print(
                f"[{i}/{n}] {g.game_id or g.opponent} "
                f"(cache {cache.hits} hits / {cache.misses} misses)"),
            motifs=args.motifs or bool(args.drills),
            motif_threshold_pp=args.motif_threshold,
        )
    finally:
        evaluator.close()
        cache.close()
    summary["player"] = player
    summary["ingest_skipped"] = skipped
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_engine_html(summary, player or "player"),
                   encoding="utf-8")
    json_path = out.with_suffix(".json")
    json_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    overall = summary["sections"]["overall"][0]
    print(
        f"{summary['games_analyzed']} games · {summary['player_moves']} "
        f"player moves · average move quality {overall['acpl']} "
        f"(lower is better) · move accuracy estimate "
        f"{overall['accuracy_est']} · big slips per 100 moves "
        f"{overall['blunders_per_100']} · cache hit rate "
        f"{summary['cache']['hit_rate_pct']}%"
    )
    if "motifs" in summary:
        m = summary["motifs"]
        print(
            f"patterns: {m['candidates']:,} moves dropped winning "
            f"chances by {m['threshold_pp']:.0f}+ points · pattern "
            f"named in {m['classified_pct']}% · {m['other']:,} other"
        )
        for direction in ("missed", "allowed"):
            top = ", ".join(
                f"{row['motif']} {row['tagged']}"
                for row in m[direction][:4] if row["motif"] != "other")
            if top:
                print(f"  {direction}: {top}")
    print(f"report: {out}\njson:   {json_path}")
    if args.drills:
        return _write_drills(summary["motifs"]["moves"], args.drill_count,
                             args.drills, args.drill_state,
                             player or "player")
    return 0



# --- personal space (Phase 1) ------------------------------------------

def _fetch_source(username, source, months, max_games, cache_dir, refresh):
    if source == "lichess":
        from .lichess import fetch_games as lichess_fetch
        return lichess_fetch(username, max_games=max_games,
                             cache_dir=cache_dir, refresh=refresh)
    from .chesscom import fetch_games as chesscom_fetch
    return chesscom_fetch(username, months=months,
                          cache_dir=cache_dir, refresh=refresh)


def _period(games):
    timed = [g.end_time for g in games if g.end_time]
    if not timed:
        return None, None
    return min(timed).date().isoformat(), max(timed).date().isoformat()


def _refresh_plan(db, pid):
    from .plan import generate_plan
    layer0_snap = db.latest_snapshot(pid, ("layer0",))
    engine_snap = db.latest_snapshot(pid, ("motifs", "engine"))
    plan = generate_plan(
        layer0_snap["payload"] if layer0_snap else None,
        engine_snap["payload"] if engine_snap else None)
    db.save_plan(pid, plan)
    return plan


def _fun_stats(db, pid, games):
    """Piece-personality stats, cached as a snapshot per game count
    (exact board tracking over thousands of PGNs is not free)."""
    snap = db.latest_snapshot(pid, ("funstats",))
    if snap and snap.get("games_count") == len(games) \
            and snap["payload"].get("cards"):
        return snap["payload"]
    try:
        from .funstats import compute_fun_stats
        stats = compute_fun_stats(games)
    except RuntimeError:
        return None  # python-chess not installed; space still renders
    if stats.get("cards"):
        db.add_snapshot(pid, "funstats", stats,
                        label="piece personality")
    return stats


def _archetype(db, pid, username, games, fun_stats,
               tz_name="America/Los_Angeles"):
    """Warrior archetype from stored games + latest snapshots.

    Engine conversion/save enrich Resilience/Precision when a local
    engine/motif snapshot exists; the basis label says so."""
    from .archetype import archetype_for_games
    layer0 = db.latest_snapshot(pid, ("layer0",))
    engine = db.latest_snapshot(pid, ("motifs", "engine"))
    summary = layer0["payload"] if layer0 else analyze(
        games, tz_name=tz_name)
    return archetype_for_games(
        games, summary, fun_stats,
        engine["payload"] if engine else None, tz_name)


def _render_space(db, pid, username, out_path):
    from .space import render_space_html
    prof = db.profile(username)
    games = db.games(pid)
    fun_stats = _fun_stats(db, pid, games)
    html_text = render_space_html(
        prof, len(games), db.ratings_by_time_class(pid),
        db.snapshots(pid), db.latest_plan(pid), db.drills(pid),
        fun_stats=fun_stats,
        archetype=_archetype(db, pid, username, games, fun_stats))
    out = Path(out_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html_text, encoding="utf-8")
    return out


def _space(args) -> int:
    from .profile import ProfileDB
    try:
        fetched, skipped = _fetch_source(
            args.username, args.source, args.months, args.max_games,
            args.cache_dir, args.refresh)
    except Exception as e:
        print(f"error: import failed: {e}", file=sys.stderr)
        return 1
    if not fetched:
        print("error: no games matched", file=sys.stderr)
        for s in skipped:
            print(f"  skipped: {s}", file=sys.stderr)
        return 1
    with ProfileDB(args.db) as db:
        pid = db.ensure_profile(args.username, source=args.source)
        new, total = db.upsert_games(pid, fetched)
        games = db.games(pid)
        summary = analyze(games, tz_name=args.tz)
        summary["player"] = args.username
        summary["ratings_by_time_class"] = db.ratings_by_time_class(pid)
        start, end = _period(games)
        summary["period_start"], summary["period_end"] = start, end
        db.add_snapshot(pid, "layer0", summary,
                        label=f"{args.source} import")
        plan = _refresh_plan(db, pid)
        out = _render_space(db, pid, args.username, args.out)
    overall = summary["sections"]["overall"][0]
    print(f"{args.username}: {new} new games stored "
          f"({total} total, {len(skipped)} skipped) · "
          f"{overall['score_pct']} points per 100 games, based on "
          f"{overall['n']:,} games")
    print(f"plan: {plan['primary_focus']['title']} · "
          f"re-test {plan['retest_date']}")
    print(f"space: {out}\ndatabase: {args.db}")
    return 0


def _plan_cmd(args) -> int:
    from .profile import ProfileDB
    with ProfileDB(args.db) as db:
        prof = db.profile(args.username)
        if prof is None:
            print(f"error: no profile for {args.username!r} — run "
                  "`blunder-atlas space` first", file=sys.stderr)
            return 2
        plan = _refresh_plan(db, prof["id"])
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(plan, indent=2), encoding="utf-8")
    print(f"primary focus: {plan['primary_focus']['title']}")
    print(f"  {plan['primary_focus']['evidence']}")
    if plan.get("secondary_focus"):
        print(f"secondary: {plan['secondary_focus']['title']}")
        print(f"  {plan['secondary_focus']['evidence']}")
    for q in plan["drill_quotas"]:
        print(f"drills: {q['drills_per_week']}/week — {q['focus']}")
    print(f"re-test: {plan['retest_date']}\nplan json: {out}")
    return 0


def _progress_cmd(args) -> int:
    from .profile import ProfileDB, progress_rows
    with ProfileDB(args.db) as db:
        prof = db.profile(args.username)
        if prof is None:
            print(f"error: no profile for {args.username!r} — run "
                  "`blunder-atlas space` first", file=sys.stderr)
            return 2
        pid = prof["id"]
        rows = progress_rows(db.snapshots(pid))
        out = _render_space(db, pid, args.username, args.out)
    for r in rows:
        delta = ("first snapshot" if r["delta"] is None
                 else f"{r['delta']:+.2f} {r['direction']}")
        from .coach import metric_label
        print(f"{metric_label(r['metric'])}: {r['latest']} "
              f"({delta}, based on {r['n']})")
    print(f"space: {out}")
    return 0


def _archetype_cmd(args) -> int:
    from .archetype import share_text
    from .profile import ProfileDB
    with ProfileDB(args.db) as db:
        prof = db.profile(args.username)
        if prof is None:
            print(f"error: no profile for {args.username!r} — run "
                  "`blunder-atlas space` first", file=sys.stderr)
            return 2
        pid = prof["id"]
        games = db.games(pid)
        fun_stats = _fun_stats(db, pid, games)
        archetype = _archetype(db, pid, args.username, games,
                               fun_stats, args.tz)
    primary = archetype["primary"]
    print(f"{primary['glyph']} {primary['title']}"
          + (f" (with a streak of "
             f"{archetype['secondary']['title']})"
             if archetype.get("secondary") else "")
          + f" · {archetype['confidence']} · based on "
            f"{archetype['games']:,} games")
    print(primary["description"])
    for axis in archetype["axes"].values():
        if axis["score"] is not None:
            print(f"  {axis['label']}: {axis['score']}/100 — "
                  + "; ".join(axis["evidence"]))
    print()
    print(share_text(archetype, fun_stats, prof["display_name"]))
    return 0


def _export_cmd(args) -> int:
    from .profile import ProfileDB
    with ProfileDB(args.db) as db:
        try:
            data = db.export_profile(args.username)
        except KeyError as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, indent=2), encoding="utf-8")
    print(f"exported {len(data['games'])} games, "
          f"{len(data['snapshots'])} snapshots, "
          f"{len(data['drills'])} drills, {len(data['plans'])} plans")
    print(f"export: {out}")
    return 0


def _snapshot_cmd(args) -> int:
    from .profile import ProfileDB
    try:
        payload = json.loads(Path(args.from_json).read_text(
            encoding="utf-8"))
    except (OSError, ValueError) as e:
        print(f"error: cannot read {args.from_json}: {e}",
              file=sys.stderr)
        return 2
    with ProfileDB(args.db) as db:
        pid = db.ensure_profile(args.username)
        sid = db.add_snapshot(pid, args.kind, payload,
                              label=args.label or args.from_json)
        plan = _refresh_plan(db, pid)
    print(f"snapshot {sid} stored ({args.kind}) · "
          f"plan refreshed: {plan['primary_focus']['title']}")
    return 0


def _compare_cmd(args) -> int:
    from .compare import compare_players, render_compare_html
    from .profile import ProfileDB
    summaries, engines, games_map = {}, {}, {}
    with ProfileDB(args.db) as db:
        for name in (args.player, args.vs):
            prof = db.profile(name)
            if prof is not None:
                pid = prof["id"]
                layer0 = db.latest_snapshot(pid, ("layer0",))
                engine = db.latest_snapshot(pid, ("motifs", "engine"))
                if layer0:
                    summaries[name] = layer0["payload"]
                if engine:
                    engines[name] = engine["payload"]
                games_map[name] = db.games(pid)
    for name in (args.player, args.vs):
        if name not in summaries:
            try:
                fetched, _skipped = _fetch_source(
                    name, args.source, args.months, args.max_games,
                    args.cache_dir, args.refresh)
            except Exception as e:
                print(f"error: import failed for {name}: {e}",
                      file=sys.stderr)
                return 1
            if not fetched:
                print(f"error: no games found for {name}",
                      file=sys.stderr)
                return 1
            summaries[name] = analyze(fetched, tz_name=args.tz)
            games_map[name] = fetched
    comp = compare_players(
        args.player, summaries.get(args.player),
        engines.get(args.player),
        args.vs, summaries.get(args.vs), engines.get(args.vs),
        games_a=games_map.get(args.player))
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_compare_html(comp), encoding="utf-8")
    json_path = out.with_suffix(".json")
    json_path.write_text(json.dumps(comp, indent=2), encoding="utf-8")
    print(f"{args.player} vs {args.vs}: "
          f"{len(comp['similarities'])} similarities, "
          f"{len(comp['differences'])} differences"
          + (" (engine compared)" if comp["engine_compared"]
             else " (Layer-0 only)"))
    if comp["head_to_head"]:
        h = comp["head_to_head"]
        print(f"head to head: {h['games']} games, "
              f"{args.player} scored {h['a_score_pct']}%")
    print(f"comparison: {out}\njson:       {json_path}")
    return 0


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        return _serve(args)
    if args.command == "engine":
        return _engine(args)
    if args.command == "drills":
        return _drills(args)
    if args.command == "archetype":
        return _archetype_cmd(args)
    if args.command == "space":
        return _space(args)
    if args.command == "plan":
        return _plan_cmd(args)
    if args.command == "progress":
        return _progress_cmd(args)
    if args.command == "export":
        return _export_cmd(args)
    if args.command == "snapshot":
        return _snapshot_cmd(args)
    if args.command == "compare":
        return _compare_cmd(args)
    if args.command != "analyze":
        return 2
    ingested = _ingest(args)
    if ingested is None:
        return 2
    unique, skipped, player = ingested
    summary = analyze(unique, tz_name=args.tz, min_opening=args.min_opening)
    summary["player"] = player
    summary["skipped"] = skipped
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_html(summary, player or "player"), encoding="utf-8")
    json_path = out.with_suffix(".json")
    json_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    overall = summary["sections"]["overall"][0]
    print(
        f"{summary['games']} games · {overall['wins']}W/{overall['draws']}D/"
        f"{overall['losses']}L · {overall['score_pct']} points per "
        f"100 games (likely range {overall['ci_low']}–"
        f"{overall['ci_high']})"
    )
    if skipped:
        print(f"skipped {len(skipped)} game(s); reasons in {json_path}")
    print(f"report: {out}\njson:   {json_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
