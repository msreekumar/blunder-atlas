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
## v0.6 — Personal space, Phase 1 (shipped)
- Lichess public-API import (NDJSON, no token, serial + cached +
  429 backoff), normalized into the shared Game model
- SQLite profile database (`data/blunder-atlas.db`, gitignored):
  profiles, deduplicated games across sources, dated snapshots
  (layer0/engine/motifs), drills + SRS state, coaching plans;
  versioned JSON export + re-import, no credentials ever
- `blunder-atlas space`: import → Layer-0 snapshot → coaching plan →
  personal-space dashboard (journey timeline, progress deltas vs
  previous snapshot with n, latest diagnosis, plan, drill queue)
- Coaching-plan generator: rule-based, every recommendation cites
  its number; primary/secondary focus, drill quotas, opening
  repairs, session rules, tailored pre-move checklist, measurable
  targets, +4-week re-test; thinking-system framing
- Player comparison: any two public Chess.com/Lichess usernames,
  similarities within stated tolerances, largest differences with n
  for both, relative strengths/weaknesses, openings/daypart/
  time-class, head-to-head; engine/motif cuts only when both
  snapshots exist locally
- CLI: space / plan / progress / export / snapshot / compare;
  drills can save into the profile database (`drills --db`)
- Vision in `docs/VISION.md`: local-first gym, hosted demo as
  front door, cloud sync later/optional

## v0.6.1 — Coach-voice presentation pass (shipped)
- Plain-language labels everywhere user-facing (demo, local app, space,
  reports, compare, drills): points per 100 games, better/worse than
  expected, likely range, based-on samples, average move quality;
  technical terms demoted to a glossary in each report
- Strengths-first coach summary (number-backed, sample-gated, no
  generic praise), one focus, this week's actions, re-test
  accountability; kind framing, amber focus, green strengths, no
  red-shaming; "What this means / What to do" under major sections
- Presentation only: no metric or number changes; parity intact

## v0.7 — Coach-first live page (shipped)
- Results hierarchy redesigned around the coach, not the tables:
  strengths-first coach card, tickable "Your week" checklist
  (persisted per username in localStorage), opening-repair cards
  from the player's own losses (plain-language diagnosis, one
  tailored repair idea per opening family, sample-game links),
  playable in-page starter drills (8 generic defensive
  hanging-piece/fork positions, legality-verified), four-week
  accountability/re-test card
- All detailed tables + KPI cards + glossary collapsed under
  "See the numbers behind this" — evidence available, not the
  first impression; mobile-first card design, larger type
- Local web app mirrors the hierarchy (summary-only data)
- No metric changes; JS parity intact. Personalized in-page
  engine/drills await browser Stockfish WASM

## v0.7.1 — Mobile + returning visitor (shipped)
- Live page audited for phones: single-column stacking, full-width
  16px form fields (no iOS zoom), 48px+ tap targets, board scales to
  viewport, collapsed tables scroll inside their card, safe-area
  padding, no horizontal page scroll
- Returning visitors resume instantly: last review summary (not raw
  games), preferences, week checklist, and drill progress persist in
  versioned localStorage keys (capped/pruned, quota- and
  corruption-safe); welcome-back banner with Refresh / Start fresh,
  staleness and re-test-due nudges, "since last time" delta on
  refresh, export/import saved state, "Forget my data on this device"
- Local-first privacy: no accounts, nothing sent to a server;
  clearing browser data erases it

## v0.7.2 — Thinking principles (shipped)
- Small library of paraphrased thinking habits inspired by GM Igor
  Smirnov's thinking-system approach (no course content), mapped
  deterministically to the diagnosis: allowed tactics -> "what does
  my opponent want?", conversion leak -> simplify/restrict
  counterplay, middlegame leak -> improve worst piece + prophylaxis,
  missed tactics -> candidate moves, king-safety and forward-pressure
  (only when signals cluster) gated on their numbers, fighting back
  as a strength. 1 primary + up to 2 supporting, each citing its
  triggering number; no engine data -> none chosen
- Woven into coach summary, plan checklist, space dashboard, and
  drill explanations; rule-based templates, no LLM
- Hosted-demo mirror shipped in v0.8 (Layer-0-adapted selection)

## v0.8 — Launch pack (shipped)
- Thinking principles mirrored on the hosted demo + local web app:
  same paraphrased habits/attribution, selection adapted honestly
  to Layer-0 signals (mate losses, steadiness, windows, openings,
  colour gap) with the basis stated; weekly actions train the
  primary principle's question
- Piece-personality fun stats: Python exact board tracking
  (`funstats.py`) + JS SAN/board tracker in the browser, verified
  identical on a real 4,090-game dataset; favorite/most-given-away/
  rescue/most-protected pieces, queen adventures, king walks, pawn
  heroes, first blood — shareable cards + copy-to-share text in the
  demo and personal space (snapshot-cached there)
- Launch readiness: README/LAUNCH refreshed for LinkedIn traffic;
  profile polish remains a five-minute manual step (see LAUNCH.md)

## v0.9 — Warrior archetype + quick-share card (shipped)
- Overall fighting personality from verified signals: five axes
  (Aggression, Resilience, Precision, Patience, Chaos) scored 0–100
  with cited evidence and sample-size gates; deterministic,
  identity-positive archetypes (Relentless Attacker, Fortress,
  Surgeon, Comeback Artist, Night-Owl Warrior, Endgame Grinder,
  Chaos Merchant, Complete Warrior; still forming under 30 games),
  primary + "streak of" secondary
- Shareable personality card on the demo after the fun stats:
  canvas-rendered 1080×1350 PNG (system fonts/drawn glyphs only),
  Web Share API with download/copy-text fallbacks, top piece-
  personality lines, `?vs=username` compare prompt for friends;
  archetype persists in returning-visitor storage
- Python parity (`archetype.py`): space page card + share text,
  `blunder-atlas archetype` CLI; local engine snapshot enriches
  Resilience/Precision via save/conversion, labelled

## v0.10 — Lichess demo + specific repairs (shipped)
- Platform toggle on the hosted demo: Lichess public-API NDJSON
  (rated bullet/blitz/rapid/classical, 5,000-game cap stated),
  normalized into the same game shape; termination mapped into the
  shared vocabulary; source-aware storage/prefs/week/share links
  (`?vs=name&src=lichess`), legacy saves migrate as Chess.com
- Engine snapshot from Lichess-analyzed games: per-move evals ->
  win% blunder/mistake counts, average move quality, phase split,
  coverage labelled, 20+ analyzed-game gate — real engine numbers
  in the browser for Lichess users before Stockfish WASM lands
- Specific opening repairs from the player's own branches (own-move
  choice vs alternative, or opponent move met badly), sample-gated;
  repairs ranked by points impact; "Your week" moved below drills
  and repairs per friend feedback

## v0.11 — Piece-stats deepening (shipped)
- Threatened-piece save outcomes per piece type; headline card is
  bishop vs knight active save rate ("favorite child") because
  equal value makes it a true preference signal — queen/rook rates
  stay in the details; given-away-while-undefended share per piece
- Light vs dark bishop split (moves, captures, mates, threats,
  original survival) + bishop-pair keep rate at move 20
- Trade quality from same-square recapture chains: net material
  overall and for player-initiated trades by ahead/level/behind,
  bishops captured by knight/pawn (active-bishop heuristic
  labelled); sample-gated Smirnov-inspired tip, kind and cited
- JS/Python parity identical on Manu's 4,090 games (all fields,
  cards, share text)

## v0.12 — Section navigation (shipped)
- Sticky section nav on the demo dashboard: left rail ≥1024px,
  horizontal chip bar below that (48px targets, active chip
  auto-centred), scrollspy via IntersectionObserver with an
  activation band near the viewport top, smooth scroll respecting
  prefers-reduced-motion, scroll-margin so the sticky bar never
  covers headings, aria-current + keyboard-focusable links
- Nav renders with the dashboard (hidden on landing), rebuilds on
  re-render/restore with the old observer disconnected; Warrior
  entry omitted when no archetype; Numbers opens the details

## v0.13 — Specificity pass (shipped)
- 7-profile audit (reports/specificity-audit-2026-12-16.md): evidence
  tailored, story converged (~49% digit-bearing sentences, template
  overlap up to 0.948). Fixes: "Undefined" opening filter;
  impact-ranked focus across categories with runner-up; residual-
  based repairs; accuracy/absolute strengths; personality cards
  ranked by distinctiveness vs documented anchors; archetype
  calibration (Chaos 63→68, Surgeon 65→70, rarer labels eased,
  Night-Owl anchor preserved); drills ordered by principle/focus;
  progress v2 (previous focus/target/axes, emerging/resolved
  leaks, strength retained/lost, overlap labelled)

## Phase 2 — the gym floor (next)
- Board viewer for blunder/drill positions in the dashboard
- Opening-repair packs from leaking lines; session rules + streaks
- Monthly re-test ritual (snapshot diff as the headline)

## Future — browser engine
- Stockfish WASM in the hosted demo so the public page gets engine +
  motif analysis and personalized drills from the player's own
  games without a server (chosen after motifs, Dec 2026)
