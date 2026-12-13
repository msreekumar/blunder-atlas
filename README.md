# Blunder Atlas

Analyze your own chess games and find out — honestly — where you're strong,
what you keep missing, and when you play your worst chess.

Most chess stats pages show bare percentages. Blunder Atlas shows every
number with its sample size and a 95% confidence interval, flags small
samples instead of headlining them, and labels correlations as correlations.

## Status: v0.1 (Layer 0 — metadata, no engine yet)

Working now:

- **Ingest** from the Chess.com Published-Data API (public, read-only, no
  key, serial requests, local cache) and from PGN files (OTB scoresheets,
  Lichess exports, anything with headers).
- **Metrics** with n + Wilson 95% CI on score% (win = 1, draw = 0.5):
  overall, hour of day and weekday in your timezone, color, time class,
  opening (minimum-sample filter), opponent rating relative to you,
  termination type, position in session (tilt/fatigue check), and score
  after a win/draw/loss in the same session. Daypart tables also show
  Elo-expected score and the residual (actual − expected), overall and
  within each time class, so a time-of-day pattern is checked against
  opponent strength and time-class mix rather than headlined raw.
- **Report**: self-contained HTML (inline CSS, no external assets) plus a
  JSON summary with the same numbers.

## Quick start

```bash
pip install -e .
blunder-atlas analyze --username YourChessComName --months 12 \
    --out reports/report.html
blunder-atlas analyze --pgn my-otb-games.pgn --player "Your Name" \
    --out reports/otb.html
```

Both sources can be combined in one run. Raw downloads are cached under
`data/cache/` and reports land in `reports/` — both are gitignored, because
your games are your data.

## Architecture

```
src/blunder_atlas/
  models.py    normalized Game record (player's perspective)
  chesscom.py  Published-Data API ingest + normalization
  pgn.py       PGN header/movetext parsing, skip reasons, never guesses
  metrics.py   buckets, Wilson CIs, sessions, tilt
  report.py    self-contained HTML report
  cli.py       argparse CLI
```

Python core, stdlib + `requests`. Tests use synthetic fixtures only — no
network, no real games.

## Honest-statistics notes

- Wilson intervals are computed on the score proportion; with draws present
  that is an approximation, and the report says so.
- Buckets under 30 games are flagged ⚠. Openings need 20+ games by default.
- Sessions are inferred from game end times with a 60-minute gap rule.
- Time-of-day patterns can be confounded (night games may be blitz, or
  against stronger opponents). v0.1 surfaces the pattern; it does not
  claim a cause.

## Roadmap

- **v0.2** — Stockfish locally via python-chess (free, unlimited,
  reproducible; Lichess cloud eval is cache-only and hosted Stockfish APIs
  are depth-capped, so neither is a foundation). Eval cache by position,
  blunder/ACPL by phase and clock, conversion and defense rates.
- **v0.3** — Tactic-motif classifier: hanging piece, fork, pin, discovered
  attack, back-rank, missed mate — counted across your games, with the
  actual positions linked.
- **v0.4** — Web dashboard + board viewer, public demo on sample data.
- **v0.5** — Drills generated from your own missed tactics; Lichess import.

## License

MIT. Stockfish (v0.2+) is invoked as a separate GPLv3 binary, not vendored.
