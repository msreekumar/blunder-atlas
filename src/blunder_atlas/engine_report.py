"""Self-contained HTML report for Layer-1 engine analysis."""
from __future__ import annotations

import html

from .report import _CSS

_TITLES = {
    "overall": "Overall",
    "by_color": "By color",
    "by_phase": "By phase",
    "by_time_class": "By time class",
    "by_daypart": "By daypart (game end time)",
    "by_clock": "By clock remaining before the move",
    "by_opening": "By opening (minimum move sample applied)",
}


def _fmt(v, suffix=""):
    return "—" if v is None else f"{v}{suffix}"


def _row(b: dict) -> str:
    flag = ' <span class="small" title="small sample">⚠</span>' \
        if b["small_sample"] else ""
    return (
        f"<tr><td>{html.escape(b['label'])}{flag}</td>"
        f"<td>{b['moves']}</td><td>{b['games']}</td>"
        f"<td>{_fmt(b['acpl'])}</td><td>{_fmt(b['mean_win_loss_pp'])}</td>"
        f"<td>{_fmt(b['accuracy_est'])}</td>"
        f"<td>{b['blunders_per_100']}</td>"
        f"<td>{b['blunder_mistake_per_100']}</td>"
        f"<td>{b['blunder']}/{b['mistake']}/{b['inaccuracy']}</td></tr>"
    )


def render_engine_html(summary: dict, player_label: str) -> str:
    cache = summary["cache"]
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>Blunder Atlas engine report — {html.escape(player_label)}</title>",
        f"<style>{_CSS}</style></head><body>",
        "<h1>Blunder Atlas — engine report</h1>",
        f"<p class='sub'>{html.escape(player_label)} · "
        f"{summary['games_analyzed']} games · {summary['player_moves']} "
        f"player moves · {html.escape(summary['engine'])} "
        f"({html.escape(summary['settings'])}) · times in "
        f"{html.escape(summary['timezone'])}</p>",
        f"<p class='note'>Eval cache: {cache['hits']} hits / "
        f"{cache['misses']} misses"
        + (f" ({cache['hit_rate_pct']}% hit rate)"
           if cache["hit_rate_pct"] is not None else "")
        + f" · {summary['games_skipped']} game(s) skipped "
        "(reasons in the JSON).</p>",
    ]
    conv, save = summary["conversion"], summary["save"]
    parts.append(
        "<h2>Conversion and defense</h2><table>"
        "<tr><th>Situation</th><th>Games</th><th>W/D/L</th><th>Score%</th></tr>"
        f"<tr><td>Reached ≥ +2.00 (conversion)</td><td>{conv['games']}</td>"
        f"<td>{conv['wins']}/{conv['draws']}/{conv['losses']}</td>"
        f"<td>{_fmt(conv['score_pct'], '%')}</td></tr>"
        f"<tr><td>Reached ≤ −2.00 (save)</td><td>{save['games']}</td>"
        f"<td>{save['wins']}/{save['draws']}/{save['losses']}</td>"
        f"<td>{_fmt(save['score_pct'], '%')}</td></tr></table>"
    )
    for name, buckets in summary["sections"].items():
        if not buckets:
            continue
        parts.append(f"<h2>{_TITLES.get(name, name)}</h2><table>")
        parts.append(
            "<tr><th>Bucket</th><th>Moves</th><th>Games</th><th>ACPL</th>"
            "<th>Mean win% loss</th><th>Accuracy est.</th>"
            "<th>Blunders /100</th><th>Blunder+mistake /100</th>"
            "<th>B/M/I</th></tr>"
        )
        parts.extend(_row(b) for b in buckets)
        parts.append("</table>")
    if summary["worst_blunders"]:
        parts.append("<h2>Worst moves by win% loss</h2><table>")
        parts.append(
            "<tr><th>Move</th><th>Phase</th><th>Win% before → after</th>"
            "<th>Loss pp</th><th>Clock</th><th>Game</th><th>FEN before</th></tr>"
        )
        for r in summary["worst_blunders"]:
            clock = "—" if r["clock_s"] is None else f"{r['clock_s']:.0f}s"
            gid = r["game_id"] or ""
            link = (f"<a href='{html.escape(gid)}'>game</a>"
                    if gid.startswith("http") else html.escape(gid))
            dots = "." if r["color"] == "white" else "..."
            parts.append(
                f"<tr><td>{r['move_number']}{dots} {html.escape(r['san'])}</td>"
                f"<td>{r['phase']}</td>"
                f"<td>{r['win_before']} → {r['win_after']}</td>"
                f"<td>{r['win_loss_pp']}</td><td>{clock}</td><td>{link}</td>"
                f"<td style='text-align:left;font-size:.78rem'>"
                f"{html.escape(r['fen_before'])}</td></tr>"
            )
        parts.append("</table>")
    t = summary["thresholds_pp"]
    parts.append(
        "<p class='note'>Win% uses the Lichess formula on centipawns; "
        f"classification by win% loss: blunder ≥ {t['blunder']:.0f}pp, "
        f"mistake ≥ {t['mistake']:.0f}pp, inaccuracy ≥ {t['inaccuracy']:.0f}pp. "
        "ACPL caps evals at ±1000cp (mate = ±1000). Accuracy is the Lichess "
        "per-move estimate averaged — it will not match Chess.com's number. "
        "Phase: endgame when combined non-pawn material ≤ 26, opening "
        "through move 10, else middlegame. ⚠ = under 100 moves: treat as "
        "noise. Daypart uses game end time and is a correlation, not a "
        "cause — clock and phase mix differ by hour. Conversion/save count "
        "a game once if the eval ever crossed ±2.00.</p>"
        "</body></html>"
    )
    return "\n".join(parts)
