# Blunder Atlas

Analyze your own chess games and find out — honestly — where you're strong,
what you keep missing, and when you play your worst chess.

Most chess stats pages show bare percentages. Blunder Atlas shows every
number with its sample size and a 95% confidence interval, flags small
samples instead of headlining them, and labels correlations as correlations.

## Live demo

**[msreekumar.github.io/blunder-atlas](https://msreekumar.github.io/blunder-atlas/)**
— live once this repo is public and GitHub Pages is enabled
(Settings → Pages → deploy from `main`, `/docs` folder).

Enter any Chess.com username and get the full dashboard. There is no
server behind it: your browser fetches that player's public archives
directly from the Chess.com Published-Data API (which sends CORS
headers), analyzes them on the page with a JavaScript port of the Python
metrics core, and stores nothing. The JS port is verified for exact
parity against the Python report on a real 4,090-game dataset — every
section identical.

## Status: v0.1.2 (Layer 0 — metadata, no engine yet)

![How Blunder Atlas works: enter a username, fetch public archives,
analyze patterns, see the dashboard](docs/preview-flow.svg)

Working now:

- **Web app + static demo**: open it, type a Chess.com username, pick a
  period and timezone, and get a dashboard — KPI cards, daypart score vs
  Elo expectation, score by hour, best/leaking openings, color and time
  class, tilt and session patterns, termination breakdown. Runs locally
  via FastAPI, or server-free as a GitHub Pages site from `docs/`.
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

## Quick start — web app

```bash
pip install "blunder-atlas[web]"   # or: pip install -e ".[web]" from a checkout
blunder-atlas serve
```

Then open <http://127.0.0.1:8000>, enter a Chess.com username, choose a
period (3/6/12/24 months or all history) and your timezone, and hit
**Analyze**. First run fetches that player's public monthly archives
serially and caches them under `data/cache/`; repeats are fast.

![Report preview rendered from a real 12-month aggregate: KPI cards,
daypart residuals vs Elo expectation, best and leaking openings](docs/preview-report.svg)

The web app has no auth and is local-first by design. Don't expose it
publicly without adding rate limiting — every analysis can trigger
requests to the Chess.com public API, and upstream courtesy applies.

## Quick start — CLI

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
  web.py       FastAPI app (optional [web] extra) + JSON API
  static/      dashboard UI (HTML/CSS/JS, no external assets)
  cli.py       argparse CLI (analyze + serve)
```

```
docs/                  GitHub Pages demo (static, server-free)
  index.html app.css   same dashboard design as the local web app
  app.js               browser fetch + JS port of normalization/metrics
  LAUNCH.md            go-public checklist + LinkedIn draft
```

Python core, stdlib + `requests`; the web app adds FastAPI/uvicorn as an
optional extra, and the CLI keeps working without them. Tests use
synthetic fixtures only — no network, no real games.

Development:

```bash
pip install -e ".[dev]"
pytest -q                       # Python suite (also what CI runs)
node --test "tests/js/*.test.mjs"   # JS demo port suite
```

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
- **v0.4** — Board viewer for motif examples in the dashboard.
- **v0.5** — Drills generated from your own missed tactics; Lichess import.

(The web dashboard originally planned for v0.4 shipped early in v0.1.1,
and the server-free public demo in v0.1.2.)

## License

MIT. Stockfish (v0.2+) is invoked as a separate GPLv3 binary, not vendored.
