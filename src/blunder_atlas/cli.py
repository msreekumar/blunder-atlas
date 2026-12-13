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


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "serve":
        return _serve(args)
    if args.command != "analyze":
        return 2
    if not args.username and not args.pgn:
        print("error: give --username and/or --pgn", file=sys.stderr)
        return 2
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
            return 2
        parsed, sk = games_from_pgn_file(path, player)
        games += parsed
        skipped += [f"{path}: {s}" for s in sk]
    # Dedupe identical source+id (e.g. overlapping imports)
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
        return 1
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
