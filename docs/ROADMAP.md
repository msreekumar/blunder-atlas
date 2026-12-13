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

## v0.2 — Engine analysis (Layer 1)
- Local Stockfish via python-chess UCI; optional Lichess cloud-eval cache lookup
- Per-move eval, win% loss, blunder/mistake/inaccuracy classification
- ACPL and accuracy by phase, color, opening, and clock remaining
- Conversion rate when winning, save rate when losing, king-safety incidents
- Eval cache keyed by position; analyze a smart subset first, incrementally

## v0.3 — Missed-tactic motifs (Layer 2)
- Classify missed opportunities: hanging piece, fork, pin, skewer,
  discovered attack, back-rank mate, missed mate, trapped piece
- Motif frequency with clock/phase context, linked to the actual positions

## v0.4 — Board viewer + public demo
- Board viewer for motif examples in the web dashboard
  (the dashboard itself shipped early, in v0.1.1)
- Public demo with sample data

## v0.5 — Drills
- Puzzles generated from your own missed-tactic positions
- Spaced repetition tracked by motif; Lichess import
