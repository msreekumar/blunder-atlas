# Roadmap

## v0.1 — Layer 0 metadata analysis (shipped)
- Chess.com Published-Data API ingest (serial, cached) and PGN-file ingest
- Win/score patterns by hour of day, weekday, color, opening, time class,
  termination, session position, and previous-game result (tilt)
- Every bucket: sample size, W/D/L, score %, Wilson 95% confidence interval
- Elo-expected score and residual by daypart, overall and by time class,
  so time-of-day findings are checked against opponent strength and format mix
- Self-contained HTML report + JSON summary

## v0.1.1 — Web app (shipped)
- FastAPI app as optional `[web]` extra; `blunder-atlas serve` runs it locally
- Enter a Chess.com username, period, and timezone; get a dashboard:
  KPI cards, daypart residual chart, score by hour, best/leaking
  openings, color/time class, tilt/session, termination
- Self-contained static UI (no CDN assets), clean JSON errors,
  input validation, local-first with no auth
- README flow + report previews (SVG, rendered from real aggregate data)

## v0.1.2 — Public GitHub Pages demo (shipped; live)
- Static, server-free demo in `docs/`: enter a Chess.com username and the
  browser fetches public archives directly from the Chess.com API
  (serial, with progress), analyzes locally, stores nothing
- JavaScript port of normalization + metrics, verified for exact parity
  against the Python report on a real 4,090-game dataset (all sections
  identical); Node test suite in `tests/js/`
- Same dashboard as the local web app; privacy note and repo link on page
- `docs/LAUNCH.md`: go-public checklist and LinkedIn launch draft
- The hosted demo is the showcase link; the local FastAPI app remains
  the development environment

## v0.2 — Engine analysis (Layer 1, shipped)
- Local Stockfish via python-chess UCI as optional `[engine]` extra;
  Stockfish is an external GPLv3 binary, never vendored; friendly
  errors when python-chess or the binary is missing
- `blunder-atlas engine` CLI: Chess.com or PGN ingest, time-class and
  max-games subsetting, configurable nodes/depth, threads, hash
- Per-move eval before/after, Lichess win% and win% loss, cp loss
  (capped), classification (blunder ≥20pp, mistake ≥10pp,
  inaccuracy ≥5pp), phase, clock remaining and time spent
- ACPL, mean win% loss, accuracy estimate, blunder rates per 100 moves
  by color, phase, time class, daypart, clock bucket, opening — all
  with move/game sample sizes
- Conversion rate (reached ≥ +2.00) and save rate (reached ≤ −2.00);
  worst-blunder list with game links and FENs
- SQLite eval cache keyed by FEN + engine settings; incremental re-runs
- PGN legality validated ply by ply; failures reported, never guessed
- Hosted Pages demo remains Layer-0 only; engine runs locally
  (browser Stockfish WASM is future work)

## v0.3 — Tactic motifs (Layer 2, shipped)
- Classify every mistake/blunder (win% loss threshold, default ≥10pp)
  in both directions: missed tactic (engine best move not played) and
  allowed tactic (opponent's best reply)
- Motifs: hanging piece, fork, pin, skewer, discovered attack,
  back-rank mate, missed/allowed mate, trapped piece, overloaded
  defender, honest "other"; multi-tag with documented primary priority
  and per-tag evidence (pieces/squares)
- Counts/rates per 100 moves and share of candidates by direction,
  phase, and color; example positions per motif (FEN + game link)
  ready to become drills
- Best moves stored in the eval cache; pre-v0.3 entries re-evaluated
  once, only for candidate positions
- Heuristic labels, stated as such; unclassified share reported.
  Deflection skipped rather than guessed

## v0.4 — Board viewer
- Board viewer for motif examples in the web dashboard
  (the dashboard shipped in v0.1.1, the public demo in v0.1.2)

## v0.5 — Drills (shipped)
- Puzzles generated from your own missed/allowed tactic positions:
  balanced across motif/direction buckets (allowed hanging/fork
  first), middlegame-weighted, deduplicated by game and position
- Direction-matched prompts: allowed = find a move that doesn't allow
  the tactic (the en-prise / fork pre-move check); missed = find the
  tactic. SAN/UCI answer checking, win% tolerance when evaluated
  alternatives exist
- Self-contained HTML drill page (board from FEN, flipped for Black,
  guess/check/reveal, session score, prev/next, motif explanation)
- SM-2-lite spaced repetition in local `data/drills-state.json`
  (gitignored); `--due-only` export; state never leaves the machine
- CLI: `engine --motifs --drills PATH` or standalone
  `drills --from <motif-json>`
- Tagline: "your personal chess coach, trained on your own games"
  (name stays Blunder Atlas)
- Still future: Lichess import

## Future — browser engine
- Stockfish WASM in the hosted demo so the public page gets engine +
  motif analysis without a server (chosen after motifs, Dec 2026)
