# Blunder Atlas

*Your personal chess coach, trained on your own games.*

Analyze your own chess games and find out — honestly — where you're strong,
what you keep missing, and when you play your worst chess.

Most chess stats pages show bare percentages. Blunder Atlas shows every
number with its sample size and a 95% confidence interval, flags small
samples instead of headlining them, and labels correlations as correlations.

## Live demo

**[msreekumar.github.io/blunder-atlas](https://msreekumar.github.io/blunder-atlas/)**
— live demo, no install needed
(Settings → Pages → deploy from `main`, `/docs` folder).

Enter any Chess.com username and get the full dashboard. There is no
server behind it: your browser fetches that player's public archives
directly from the Chess.com Published-Data API (which sends CORS
headers), analyzes them on the page with a JavaScript port of the Python
metrics core, and stores nothing. The JS port is verified for exact
parity against the Python report on a real 4,090-game dataset — every
section identical.

## Status: v0.5.0 (metadata + engine + motifs + drills; hosted demo is Layer 0)

![How Blunder Atlas works: enter a username, fetch public archives,
analyze patterns, see the dashboard](docs/preview-flow.svg)

Working now:

- **Drills (v0.5, local)**: puzzles generated from your own classified
  missed/allowed tactic positions — balanced across motifs and
  directions, middlegame-weighted, board-first with guess (SAN or UCI),
  check/reveal, session score, and SM-2-lite spaced repetition kept in
  a local state file. Allowed-tactic drills train the pre-move check:
  *what is en prise, and what forks/pins exist after my move?*
- **Tactic motifs (v0.3, local)**: every mistake/blunder is classified
  in both directions — the tactic you *missed* (engine best move not
  played) and the tactic you *allowed* (opponent's best reply):
  hanging piece, fork, pin, skewer, discovered attack, back-rank mate,
  missed/allowed mate, trapped piece, overloaded defender, or an
  honest "other". Counts and rates per 100 moves by direction, phase,
  and color, with example positions (FEN + game link) ready to become
  drills. Labels are heuristic board geometry, not ground truth, and
  the unclassified share is reported, not hidden.
- **Engine analysis (v0.2, local)**: Stockfish via python-chess UCI
  evaluates a chosen subset of games position by position, with a
  persistent eval cache so re-runs are incremental. Per-move win% loss,
  blunder/mistake/inaccuracy classification, ACPL and accuracy estimate
  by phase, color, time class, daypart, clock remaining, and opening;
  conversion rate when winning, save rate when losing; worst-blunder
  list linked to the actual games and FENs. The hosted Pages demo
  remains Layer-0 only for now — engine analysis runs on your machine
  (browser Stockfish WASM is future work).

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

> **Windows note:** Windows has no system IANA timezone database, so
> Python's `zoneinfo` needs the `tzdata` package (installed automatically
> as a dependency on Windows since v0.2.1). If you see "Unknown
> timezone" on an older checkout, run `pip install tzdata` and restart.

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

## Engine analysis (v0.2)

Needs the optional extra plus a Stockfish binary (GPLv3, invoked as a
separate program, never bundled):

```bash
pip install "blunder-atlas[engine]"   # python-chess
# Stockfish: apt install stockfish | brew install stockfish |
#            or the official build from stockfishchess.org/download
blunder-atlas engine --username YourChessComName --months 3 \
    --time-class rapid --max-games 300 --nodes 50000 \
    --out reports/engine.html
# PGN files work too:
blunder-atlas engine --pgn my-otb-games.pgn --player "Your Name"
```

Use `--stockfish PATH` if the binary is not on your PATH, `--depth N`
instead of `--nodes`, and `--threads` / `--hash-mb` to tune. At 50k
nodes per position, budget roughly 4 seconds per rapid game on a
modern laptop; every position is cached in
`data/cache/engine_evals.sqlite` keyed by FEN + engine settings, so
extending the subset later only evaluates the new positions.

What it measures, with definitions stated in the report itself:

- Win% from the Lichess formula on centipawns; classification by win%
  loss on your move: **blunder ≥ 20pp, mistake ≥ 10pp, inaccuracy ≥ 5pp**
- ACPL with evals capped at ±1000cp (mate = ±1000), accuracy as the
  Lichess per-move estimate averaged (labelled an estimate; it will
  not match Chess.com's number)
- Phase: endgame when combined non-pawn material ≤ 26, opening through
  move 10, else middlegame
- Clock remaining from `[%clk]` annotations, time spent per move
- Conversion (reached ≥ +2.00 → eventual score) and save
  (reached ≤ −2.00 → eventual score), each game counted once
- PGN legality is validated ply by ply; games that fail are reported
  with reasons, never guessed

## Tactic motifs (v0.3)

Add `--motifs` to the engine command:

```bash
blunder-atlas engine --username YourChessComName --months 3 \
    --time-class rapid --max-games 300 --motifs \
    --out reports/engine.html
# --motif-threshold 20 classifies blunders only (default 10 = mistake+)
```

Every player move losing at least the threshold in win% is classified
in both directions. **Missed**: the engine's best move in the position
before your move was a tactic you didn't play. **Allowed**: the
opponent's best reply was a tactic your move made possible. A move can
carry several tags; a primary motif is picked by a documented priority
(back-rank mate > mate > hanging piece > fork > discovered attack >
skewer > pin > trapped piece > overloaded defender > other), and every
tag carries evidence — the pieces and squares involved.

Detection is board geometry on the best move / best reply: attackers
and defenders, SEE-style capture accounting, pins, rays. Two fallbacks
apply when a direction otherwise has no tag: a capturable hanging
piece (SEE ≥ 200cp) and engine mate scores. Deflection is not
implemented — it isn't cleanly detectable this way, so we skip it
rather than guess.

Honest limits: these are heuristic labels, not ground truth. A quiet
best move that *prepares* a tactic, or a tactic whose point is two
moves deep, usually lands in "other" — and that share is reported.
Tagged counts are multi-label and can exceed the candidate count;
primary counts sum to the candidate count per direction. Best moves
are stored in the eval cache; pre-v0.3 cache entries are re-evaluated
once, only for the positions that need a best move.

## Drills (v0.5)

Generate a drill set from your own motif positions, either in the same
engine run or later from the saved motif JSON:

```bash
# in one run (implies --motifs):
blunder-atlas engine --username YourChessComName --months 3 \
    --time-class rapid --max-games 300 --motifs \
    --out reports/engine.html --drills reports/drills.html
# or standalone, no engine needed:
blunder-atlas drills --from reports/engine.json \
    --count 20 --out reports/drills.html
# later sessions: only what's due
blunder-atlas drills --from reports/engine.json --due-only
```

Selection is balanced across (direction, motif) buckets weighted
toward the usual leaks — allowed hanging pieces and forks first, then
missed tactics — middlegame-weighted, one drill per game/position
where possible, preferring clear large win%-loss examples. The prompt
matches the direction: allowed-tactic drills ask for a move that
doesn't allow the tactic; missed-tactic drills ask you to find the
shot. Answers are checked in SAN or UCI against the engine best move;
if a position carries evaluated alternatives, any move within the
stated win% tolerance (default 5pp) is accepted too — otherwise we
don't guess that another move was good enough.

The drill page is a single self-contained HTML file (board rendered
from FEN, flipped for Black, no external assets) that works opened
from disk. Spaced repetition is SM-2-lite: correct answers grow the
interval (1 day, 3 days, then interval × ease), wrong answers reset
to tomorrow and drop the ease. State lives in
`data/drills-state.json` (gitignored, never leaves your machine); the
page keeps it in your browser and can export the updated file for the
CLI's `--due-only`. The hosted Pages demo remains Layer-0 only —
drills are generated locally from your own games.


## Architecture

```
src/blunder_atlas/
  models.py    normalized Game record (player's perspective)
  chesscom.py  Published-Data API ingest + normalization
  pgn.py       PGN header/movetext parsing, skip reasons, never guesses
  metrics.py   buckets, Wilson CIs, sessions, tilt
  engine.py    Stockfish UCI, eval cache, per-move classification
  motifs.py    Layer-2 tactic-motif classifier (missed vs allowed)
  drills.py    Layer-3 drills from motif positions + SM-2-lite SRS
  engine_report.py  Layer-1 HTML report
  report.py    self-contained HTML report
  web.py       FastAPI app (optional [web] extra) + JSON API
  static/      dashboard UI (HTML/CSS/JS, no external assets)
  cli.py       argparse CLI (analyze + engine + drills + serve)
```

```
docs/                  GitHub Pages demo (static, server-free)
  index.html app.css   same dashboard design as the local web app
  app.js               browser fetch + JS port of normalization/metrics
  LAUNCH.md            go-public checklist + LinkedIn draft
```

Python core, stdlib + `requests`; the web app adds FastAPI/uvicorn and
the engine layer adds python-chess, both optional extras — the core CLI
and the Pages demo keep working without them. Tests use synthetic
fixtures and a stub evaluator only — no network, no real games, no
Stockfish in CI.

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
  against stronger opponents). The reports surface patterns; they do
  not claim causes. Engine buckets under 100 moves are flagged ⚠.

## Roadmap

- **v0.4** — Board viewer for motif examples in the dashboard.
- Lichess import.

(The web dashboard originally planned for v0.4 shipped early in v0.1.1,
the server-free public demo in v0.1.2, the engine layer in v0.2, and
the motif classifier in v0.3, and drills in v0.5. The hosted demo is Layer-0 only;
Stockfish WASM in the browser is a possible future step.)

## License

MIT. Stockfish (v0.2+) is invoked as a separate GPLv3 binary, not vendored.
