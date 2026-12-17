# Blunder Atlas

*Your personal chess coach, trained on your own games.*

Analyze your own chess games and find out — honestly — where you're strong,
what you keep missing, and when you play your worst chess.

Most chess stats pages show bare percentages and jargon. Blunder Atlas
talks like a pragmatic, kind coach: strengths first, one clear focus,
plain-language numbers ("51.6 points per 100 games", not "score %"),
every claim saying how many games it is based on, and a plan with a
re-test date so progress is accountable over time. Technical terms live
in a glossary at the bottom of each report, not as labels you must decode.

## Live demo

**[msreekumar.github.io/blunder-atlas](https://msreekumar.github.io/blunder-atlas/)**
— live demo, no install needed
(Settings → Pages → deploy from `main`, `/docs` folder).

Enter any Chess.com username and meet your coach. The page is
coach-first, not table-first: strengths first, one focus, thinking
principles chosen from your patterns, a "Your week" checklist you
can tick off, your piece-personality fun stats (favorite piece, most
given away, rescue piece, queen adventures, king walks), a warrior
personality card (archetype + five fighting-style axes, shareable as
a PNG or text with a compare link for friends), opening-repair cards built from your own
losses (with sample games), playable starter defensive drills in
the page, and a four-week re-test deal — with every detailed table
collapsed under "See the numbers behind this" for when you want
the evidence. There is no server behind it: your browser fetches that player's public archives
directly from the Chess.com Published-Data API (which sends CORS
headers), analyzes them on the page with a JavaScript port of the Python
metrics core. Returning visitors don't redo everything: the last
review summary (not raw games), week checklist, and drill progress are
kept in that browser's local storage only — no account, nothing sent to
a server, with export/import and a "Forget my data on this device"
button on the page. Refreshing banks the previous summary so the coach
can show a gentle "since last time" trend. The page is mobile-friendly:
single-column cards, 48px tap targets, a board that scales to the
phone, and tables that scroll inside their card instead of breaking
the layout. The JS port is verified for exact
parity against the Python report on a real 4,090-game dataset — every
section identical.

## How to read your report

Start at the top: **From your coach** — what's already working (with the
numbers that earned it), one focus, this week's actions, and when we
re-test. Then the tables, if you want the detail:

- **Points scored** — win = 1, draw = ½. 51.6 means 51.6 points per
  100 games. (Technical name: score %.)
- **Better/worse than expected** — points per 100 games above or below
  what the two ratings predicted. +9.3 is about 9 extra points per 100
  games. (Technical name: Elo residual.)
- **Likely range** — where your true level most plausibly sits, given
  how many games we saw. (Technical name: 95% confidence interval.)
- **Based on X games/moves** — the evidence behind a number. ⚠ means
  based on few: a hint, not a verdict.
- **Average move quality** — how much the engine thinks you give away
  per move (100 = one pawn); lower is better, rough guide only.
  (Technical name: ACPL.)
- **Blunder / mistake** — a move that dropped your winning chances by
  20+ / 10+ points. A trainable pattern, not a character trait.

Strengths are only claimed when the data earns them, mistakes are framed
as patterns to train, and focus areas are shown in warm amber — never
red-shaming. Every report ends with the same glossary.

## Status: v0.13.2 (share UX: copy compare link / card image)

![How Blunder Atlas works: enter a username, fetch public archives,
analyze patterns, see the dashboard](docs/preview-flow.svg)

Working now:

- **Share UX (v0.13.2)**: dedicated **Copy compare link** (only the
  `?vs=` URL, also shown in a selectable field), **Copy card image**
  puts the PNG on the clipboard for pasting into WhatsApp Web /
  LinkedIn where the browser supports it (honestly labelled
  "downloads instead" where it doesn't), **Share my card** keeps
  file-capable Web Share and on desktop falls back to copy-image
  then download, and the text button is labelled **Copy share text**.

- **Share-card fix (v0.13.1)**: the warrior personality card now uses
  a short favorite-child headline (both save percentages, one line)
  instead of ellipsis-truncating the full headline mid-thought, with
  stepwise font shrink and word-boundary truncation as a safety net.

- **Specificity pass (v0.13)**: from a 7-profile audit — focus is
  impact-ranked across daypart/opening/colour/format/tilt/king-safety
  (points left on the table vs your own baseline, runner-up named),
  opening repairs gate on residual vs expectation so strong players
  get "below your standard" repairs, accuracy earns strengths,
  personality cards rank by distinctiveness vs typical anchors,
  archetype gates recalibrated, drills order by your principle, and
  progress deltas track previous focus/target/axes/emerging leaks.
  Placeholder opening names ("Undefined") are never named.

- **Section navigation (v0.12)**: once the dashboard renders, a
  sticky topic nav follows the scroll — a left rail on desktop
  (≥1024px), a horizontal chip bar on phones — highlighting the
  section you're reading (Coach, Warrior, Personality, Drills,
  Repairs, Your week, Numbers) and smooth-scrolling on tap/click,
  with `prefers-reduced-motion` respected and the active chip kept
  in view. Keyboard accessible with `aria-current` on the active
  section; "Numbers" opens the collapsed tables on the way there.

- **Piece-stats deepening (v0.11)**: threatened-piece outcomes
  (moved away / defended / captured next / ignored and survived)
  with the headline comparison bishop vs knight — equal value, so
  the save-rate gap reveals the true favorite child, not the
  value-trivial queen/rook ranking (full table in the details);
  given-away-while-undefended shares; light- vs dark-squared
  bishop moves/captures/survival and bishop-pair keep rate; trade
  quality from recapture chains (balance overall and by
  ahead/level/behind, bishops taken by knights/pawns) with a
  rule-based, number-cited Smirnov-inspired tip — "if you trade,
  make sure you are paid". JS/Python parity identical on 4,090
  real games.

- **Lichess on the hosted demo (v0.10)**: platform toggle
  (Chess.com | Lichess) on the demo; Lichess games stream in as
  NDJSON from the public API (rated bullet/blitz/rapid/classical,
  newest 5,000 max, cap stated on the page) and feed the same coach,
  archetype, fun stats, drills and repairs. Games computer-analyzed
  on Lichess carry per-move engine evals, so the coach card gains a
  labelled **engine snapshot** — average move quality, blunders/
  mistakes per 100 moves, phase split — with its coverage stated
  (shown only with 20+ analyzed games). Saved reviews, prefs, week
  checklist and share/compare links are source-aware
  (`?vs=name&src=lichess`); pre-v0.10 saves migrate as Chess.com.
- **Specific opening repairs (v0.10)**: repair cards mine your own
  games for the recurring branch that costs you — "After 1.d4 e5
  2.dxe5, when they play 2...d6 you score 25.0 points per 100
  (based on 18 games)…" — or a move you choose that scores badly
  next to an alternative you also play, sample-gated with the
  family-level advice as fallback. Page order now leads with coach,
  archetype/share, fun stats and drills; "Your week" sits after
  opening repairs (friend feedback: it was being skipped).

- **Warrior archetype + share card (v0.9)**: how you fight, named
  kindly from your own numbers — The Relentless Attacker, The
  Fortress, The Surgeon, The Comeback Artist, The Night-Owl
  Warrior, The Endgame Grinder, The Chaos Merchant, The Complete
  Warrior (still forming under 30 games). Five axes scored 0–100 —
  Aggression, Resilience, Precision, Patience, Chaos — each citing
  its evidence with sample sizes; components with too little data
  drop out rather than guess. Primary archetype plus a "streak of"
  secondary. On the demo it renders a 1080×1350 canvas PNG card
  (Web Share where available, download/copy fallbacks) whose text
  carries a `?vs=username` compare link — friends land on a prompt
  to run their own username and share back. Python mirrors the
  rules (`archetype.py`, space page, `blunder-atlas archetype`
  CLI) and can enrich Resilience/Precision from a local engine
  snapshot's save/conversion rates, labelled when it does.
  Rule-based templates, no LLM.
- **Thinking principles (v0.7.2 local, v0.8 on the demo)**:
  paraphrased thinking habits inspired by GM Igor Smirnov's
  thinking-system approach, chosen from your diagnosis — 1 primary
  + up to 2 supporting, each citing the number that triggered it.
  Locally the choice uses engine/motif diagnosis (allowed hanging
  pieces -> "what does my opponent want?"; conversion leak ->
  simplify and restrict counterplay; middlegame leak -> improve
  your worst piece). On the hosted demo, which has no engine data,
  selection adapts honestly to Layer-0 signals (mate losses -> king
  safety, weak window -> opponent-threat check, leaking opening ->
  improve your worst piece) and says so. Rule-based templates, no
  LLM, no course material reproduced.
- **Piece-personality fun stats (v0.8)**: the joyful layer, computed
  from your PGNs with exact board tracking in Python and a tested
  SAN/board tracker in the browser (verified identical on a real
  4,090-game dataset): favorite piece, most given away, rescue
  piece, most protected, queen adventures, king walks, pawn heroes,
  first blood — kind, funny, number-cited cards with a
  copy-to-share summary. In the demo, the personal space, and
  `funstats.py`.
- **Personal space (v0.6, local)**: your gym after the warfare on
  Chess.com/Lichess. One command imports your games into a local
  SQLite profile database, banks a dated snapshot, generates a
  coaching plan from your diagnosis, and renders your space
  dashboard — journey timeline, progress deltas vs the previous
  snapshot, latest diagnosis, current plan, drill queue. Everything
  (games, snapshots, drills, plans) is stored systematically,
  revisitable, and exportable to JSON. See `docs/VISION.md`.
- **Player comparison (v0.6)**: enter another player's Chess.com or
  Lichess name and compare side by side — similarities within stated
  tolerances, biggest differences with n for both, strengths and
  weaknesses relative to each other, openings, daypart rhythm,
  head-to-head record, and engine/motif cuts when both snapshots
  exist locally.
- **Lichess import (v0.6)**: public API, no token, NDJSON streaming,
  serial + cached + 429 backoff, normalized into the same game model.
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

- **Web app + static demo (v0.7 coach-first)**: open it, type a
  Chess.com username, and meet your coach — strengths first, one
  focus, a tickable "Your week" checklist (remembered per username
  in your browser), opening-repair cards from your own losses with
  sample-game links, playable starter drills (hanging pieces and
  forks) in the page, and a four-week re-test deal. All detailed
  tables sit collapsed under "See the numbers behind this".
  Personalized drills from your own games run locally today
  (`engine --motifs --drills`); browser Stockfish WASM is next.
  Runs locally via FastAPI, or server-free as a GitHub Pages site
  from `docs/`.
- **Ingest** from the Chess.com Published-Data API and the Lichess
  public API (both read-only, no key/token, serial requests, local
  cache) and from PGN files (OTB scoresheets, anything with headers).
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


## Personal space (v0.6)

The gym you visit after playing elsewhere. Local-first: your database
is one SQLite file (`data/blunder-atlas.db`, gitignored), no account,
no credentials ever — public usernames only.

```bash
# arrive: import + snapshot + plan + dashboard in one command
blunder-atlas space --username YourChessComName --source chesscom --months 12
blunder-atlas space --username YourLichessName --source lichess --max-games 1000
# open reports/space.html

# bank an engine/motif report as a dated snapshot
blunder-atlas snapshot --username YourChessComName --kind motifs \
    --from reports/engine.json --label "300 rapid, 50k nodes"

# regenerate the coaching plan / view progress deltas
blunder-atlas plan --username YourChessComName
blunder-atlas progress --username YourChessComName

# compare with a friend (any two public usernames)
blunder-atlas compare --player YourChessComName --vs TheirName --months 12
blunder-atlas compare --player You --vs Them --source lichess

# export everything (games metadata, snapshots, drills, plans)
blunder-atlas export --username YourChessComName --out reports/export.json
```

How it fits together:

- **Database** (`profile.py`): profiles, games deduplicated by
  source+id across Chess.com/Lichess/PGN, dated snapshots
  (layer0/engine/motifs JSON payloads), drills with spaced-repetition
  state, coaching plans. Schema is idempotent-migrated; export is
  versioned JSON (`blunder-atlas-export`, schema_version 1; PGN text
  excluded) and can be re-imported — no lock-in.
- **Snapshots + progress**: every review is dated, so the dashboard
  shows latest vs previous for score%, Elo residual, ACPL, blunder
  rate, conversion/save, and each motif rate — deltas with n, and an
  honest "first snapshot banked" until a second review exists.
- **Coaching plan** (`plan.py`): rule-based and explainable. Primary
  focus from your top allowed motif (or phase leak), secondary from
  conversion/missed motifs, drill quotas per week, opening repairs
  (n≥30, clearly leaking), session rules from daypart/tilt data, a
  pre-move checklist tailored to your top motifs, measurable targets,
  and a re-test date four weeks out. Every recommendation cites the
  number that triggered it; missing layers say what to run first.
  Thinking-system framing: habits and checks over memorization.
- **Comparison** (`compare.py`): Layer-0 side by side for any two
  public usernames — score% + CI, color split, time-class mix,
  daypart rhythm, best/leaking openings, tilt, termination — plus
  head-to-head from imported games. Similarities are metrics within
  a stated tolerance; differences are the largest gaps with n for
  both and small-sample flags (excluded from verdicts). Engine/motif
  cuts appear only when both players already have local snapshots;
  a comparison never runs fresh engine analysis on the opponent.
- **Lichess** (`lichess.py`): `GET /api/games/user/{username}` NDJSON,
  descriptive User-Agent, local cache, 429 backoff. Variants and
  result-less games are skipped with reasons, never guessed.

The hosted Pages demo remains the front door (Layer-0 in the browser,
nothing stored); the personal space is the house, on your machine.
Cloud sync is a later, optional layer — see `docs/VISION.md`.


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
  lichess.py   Lichess public-API ingest (NDJSON, cached, 429 backoff)
  profile.py   SQLite profile database, snapshots, progress, export
  plan.py      rule-based coaching-plan generator (number-cited)
  principles.py thinking habits mapped to diagnosis (Smirnov-inspired)
  funstats.py  piece-personality fun stats from PGN board tracking
  archetype.py warrior archetype axes + share text from verified signals
  coach.py     coach-voice presentation: plain labels, glossary,
               strengths-first summary (words only, never numbers)
  space.py     personal-space dashboard HTML
  compare.py   player-vs-player comparison + HTML
  engine_report.py  Layer-1 HTML report
  report.py    self-contained HTML report
  web.py       FastAPI app (optional [web] extra) + JSON API
  static/      dashboard UI (HTML/CSS/JS, no external assets)
  cli.py       argparse CLI (analyze + engine + drills + serve +
               space/plan/progress/export/snapshot/compare/archetype)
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

- **Phase 2 — the gym floor**: board viewer, opening-repair packs,
  session rules/streaks, monthly re-test ritual.
- **Phase 3 — anywhere**: Stockfish WASM in the hosted demo;
  optional accounts + sync. See `docs/VISION.md`.

(The web dashboard originally planned for v0.4 shipped early in v0.1.1,
the server-free public demo in v0.1.2, the engine layer in v0.2,
the motif classifier in v0.3, drills in v0.5, the personal space
in v0.6, thinking principles + piece-personality fun stats on
the demo in v0.8, and the warrior archetype share card in v0.9.
The hosted demo is Layer-0 only.)

## Attribution

Thinking principles are paraphrased in our own words, inspired by
GM Igor Smirnov's thinking-system approach (habits and questions
over memorization). No course material is reproduced. Stockfish is
GPLv3 and invoked as a separate binary, never vendored.

## License

MIT. Stockfish (v0.2+) is invoked as a separate GPLv3 binary, not vendored.
