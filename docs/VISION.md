# Blunder Atlas — vision

*Your personal chess coach, trained on your own games.*

Blunder Atlas is the gym you visit after the warfare on Chess.com and
Lichess. You bring your username; it reviews everything you have played,
shows how you have progressed over time, builds a coaching plan tailored
to your actual leaks, and keeps your whole training history — analysis,
drills, progress — in one database you own, can revisit, and can export.

## The journey

1. **Arrive** — enter a Chess.com or Lichess username (or upload PGNs,
   including OTB scoresheets). No password, public data only.
2. **Review** — Layer-0 patterns over your whole history: score by time
   of day, opening, color, session, tilt — with sample sizes and
   confidence intervals, confounders checked.
3. **Diagnose** — engine analysis on a smart subset: where your moves
   lose win%, by phase, clock, and opening; conversion and save rates.
4. **Name the leaks** — tactic-motif classification, missed vs allowed:
   hanging pieces, forks, pins, mates — counted, with the actual
   positions.
5. **Train** — drills generated from your own positions, spaced
   repetition, a pre-move checklist aimed at your top leaks.
6. **Progress** — every review is a dated snapshot. Come back next
   month and the first screen is what changed: blunder rate, motif
   rates, conversion, rating — trend lines, not one-off reports.
7. **Plan** — a coaching plan generated from the diagnosis: this
   month's focus, drill quotas, opening repairs, session rules
   (e.g. a stop rule), and a re-test date. Thinking-system first,
   in the spirit of GM Igor Smirnov: habits and checks over
   memorization.
8. **Compare** — enter any other player's Chess.com or Lichess name
   and see them side by side with you or a friend: similarities,
   biggest differences, strengths and weaknesses, head-to-head
   record — every number with its sample size.

## The database (yours)

Everything is stored systematically and exportable:

- **Games** — normalized records from every source, deduplicated.
- **Snapshots** — dated analysis results (Layer-0, engine, motifs),
  so progress is a time series, not a pile of HTML files.
- **Drills** — positions, attempts, spaced-repetition state.
- **Plan** — coaching plans and whether the targets moved.
- **Export** — JSON/SQLite dump of everything, plus human-readable
  reports. No lock-in: your training history leaves with you.

## Architecture principles

- **Local-first.** The full experience runs on your machine; your data
  lives in a local database. The hosted demo is the front door
  (Layer-0 in the browser, nothing stored), not the house.
- **No credentials, ever.** Public APIs and PGN exports only.
- **Honest statistics.** Sample sizes, confidence intervals,
  correlations labeled as correlations, heuristic labels labeled
  as heuristics.
- **Incremental.** Eval and import caches make every revisit cheap;
  only new games get analyzed.
- **Cloud sync is a later, optional layer** — accounts, hosting, and
  privacy obligations only when there are users who need them, with
  export/delete from day one.

## Phases

- **Phase 1 — the personal space (local):** Lichess import, profile
  database (SQLite), dated snapshots + progress trends, coaching-plan
  generator from diagnosis, export. One command opens your space.
- **Phase 2 — the gym floor:** board viewer for worst blunders and
  drill positions, opening-repair packs from leaking lines, session
  rules and streaks, monthly re-test ritual.
- **Phase 3 — anywhere:** Stockfish in the browser (WASM) so the
  hosted demo does engine analysis; optional accounts + sync.
