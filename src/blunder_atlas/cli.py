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
    d.add_argument("--player", help="label for the drill page "
                                     "(default: player in the JSON)")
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
                  due_only=False) -> int:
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
                         due_only=args.due_only)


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
        f"player moves · ACPL {overall['acpl']} · accuracy est. "
        f"{overall['accuracy_est']} · blunders/100 "
        f"{overall['blunders_per_100']} · cache hit rate "
        f"{summary['cache']['hit_rate_pct']}%"
    )
    if "motifs" in summary:
        m = summary["motifs"]
        print(
            f"motifs: {m['candidates']} moves >= {m['threshold_pp']:.0f}pp "
            f"win% loss · {m['classified_pct']}% classified · "
            f"{m['other']} other"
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


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        return _serve(args)
    if args.command == "engine":
        return _engine(args)
    if args.command == "drills":
        return _drills(args)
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
        f"{overall['losses']}L · score {overall['score_pct']}% "
        f"(95% CI {overall['ci_low']}–{overall['ci_high']})"
    )
    if skipped:
        print(f"skipped {len(skipped)} game(s); reasons in {json_path}")
    print(f"report: {out}\njson:   {json_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
