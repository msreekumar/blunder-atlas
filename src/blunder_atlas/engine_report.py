"""Self-contained HTML report for Layer-1 engine analysis."""
from __future__ import annotations

import html

from .coach import (coach_summary, render_coach_html,
                    render_glossary_html)
from .report import _CSS

_TITLES = {
    "overall": "The headline",
    "by_color": "White vs Black",
    "by_phase": "Opening, middlegame, endgame",
    "by_time_class": "By format",
    "by_daypart": "By time of day (game end time)",
    "by_clock": "By time left on your clock",
    "by_opening": "Openings, move by move",
}


def _fmt(v, suffix=""):
    return "—" if v is None else f"{v}{suffix}"


def _row(b: dict) -> str:
    flag = (' <span class="small" title="based on few moves — '
            'treat as a hint">⚠</span>') if b["small_sample"] else ""
    return (
        f"<tr><td>{html.escape(b['label'])}{flag}</td>"
        f"<td>{b['moves']}</td><td>{b['games']}</td>"
        f"<td>{_fmt(b['acpl'])}</td><td>{_fmt(b['mean_win_loss_pp'])}</td>"
        f"<td>{_fmt(b['accuracy_est'])}</td>"
        f"<td>{b['blunders_per_100']}</td>"
        f"<td>{b['blunder_mistake_per_100']}</td>"
        f"<td>{b['blunder']}/{b['mistake']}/{b['inaccuracy']}</td></tr>"
    )


def _motif_section(m: dict) -> list[str]:
    parts = [
        "<h2>Tactics: what you let in, what was there for you</h2>",
        "<p class='meaning'><b>What this means:</b> the patterns "
        "behind your biggest slips. <b>What to do:</b> train the top "
        "one with drills from your own positions.</p>",
        f"<p class='note'>{m['candidates']:,} of your "
        f"{m['total_player_moves']:,} moves dropped your winning "
        f"chances by {m['threshold_pp']:.0f}+ points (a mistake or "
        f"worse). We could name the pattern in {m['classified']:,} "
        f"of them ({m['classified_pct']}%); the rest are 'other' — "
        "no pattern detected, not proof the move was fine. Labels "
        "are educated guesses from board geometry, not ground truth. "
        "A move can carry several labels.</p>",
    ]
    for direction, title in (
            ("allowed", "Tactics you let in"),
            ("missed", "Tactics that were there for you")):
        rows = m[direction]
        if not rows:
            continue
        parts.append(f"<h3>{title}</h3><table>")
        parts.append(
            "<tr><th>Pattern</th><th>Times it happened</th>"
            "<th>Main pattern</th><th>Share of big slips</th>"
            "<th>Per 100 moves</th></tr>")
        for r in rows:
            parts.append(
                f"<tr><td>{html.escape(r['motif'])}</td><td>{r['tagged']}</td>"
                f"<td>{r['primary']}</td>"
                f"<td>{_fmt(r['share_of_candidates_pct'], '%')}</td>"
                f"<td>{_fmt(r['per_100_moves'])}</td></tr>")
        parts.append("</table>")
    for key, title in (("by_phase", "Motifs by phase"),
                       ("by_color", "Motifs by color")):
        rows = m[key]
        if not rows:
            continue
        parts.append(f"<h3>{title}</h3><table>")
        parts.append(
            "<tr><th>Group</th><th>Big slips</th><th>Pattern named</th>"
            "<th>Most common pattern</th></tr>")
        for r in rows:
            top = r["top_primary_motif"] or "—"
            parts.append(
                f"<tr><td>{html.escape(r['label'])}</td>"
                f"<td>{r['candidates']}</td>"
                f"<td>{r['classified']} ({r['classified_pct']}%)</td>"
                f"<td>{html.escape(top)} ({r['top_primary_count']})</td></tr>")
        parts.append("</table>")
    if m["examples"]:
        parts.append("<h3>Example positions (these become your drills)</h3><table>")
        parts.append(
            "<tr><th>Pattern</th><th>Move</th><th>You played / best</th>"
            "<th>Winning chances lost</th><th>Why</th><th>Game</th>"
            "<th>Position (FEN)</th></tr>")
        for key in sorted(m["examples"]):
            for ex in m["examples"][key]:
                gid = ex["game_id"] or ""
                link = (f"<a href='{html.escape(gid)}'>game</a>"
                        if gid.startswith("http") else html.escape(gid))
                dots = "." if ex["color"] == "white" else "..."
                best = ex["best_san"] or ex["opp_best_san"] or "—"
                parts.append(
                    f"<tr><td>{html.escape(key)}</td>"
                    f"<td>{ex['move_number']}{dots}</td>"
                    f"<td>{html.escape(ex['played_san'])} / "
                    f"{html.escape(best)}</td>"
                    f"<td>{ex['win_loss_pp']}</td>"
                    f"<td style='text-align:left'>"
                    f"{html.escape('; '.join(ex['evidence']))}</td>"
                    f"<td>{link}</td>"
                    f"<td style='text-align:left;font-size:.78rem'>"
                    f"{html.escape(ex['fen_before'])}</td></tr>")
        parts.append("</table>")
    return parts


def render_engine_html(summary: dict, player_label: str) -> str:
    cache = summary["cache"]
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>Blunder Atlas engine report — {html.escape(player_label)}</title>",
        f"<style>{_CSS}</style></head><body>",
        "<h1>Blunder Atlas — engine report</h1>",
        f"<p class='sub'>{html.escape(player_label)} · based on "
        f"{summary['games_analyzed']:,} games and "
        f"{summary['player_moves']:,} of your moves · "
        f"{html.escape(summary['engine'])} "
        f"({html.escape(summary['settings'])}) · times in "
        f"{html.escape(summary['timezone'])}</p>",
        render_coach_html(coach_summary(None, summary)),
        f"<p class='note'>Eval cache: {cache['hits']} hits / "
        f"{cache['misses']} misses"
        + (f" ({cache['hit_rate_pct']}% hit rate)"
           if cache["hit_rate_pct"] is not None else "")
        + f" · {summary['games_skipped']} game(s) skipped "
        "(reasons in the JSON).</p>",
    ]
    conv, save = summary["conversion"], summary["save"]
    parts.append(
        "<h2>Closing out, and fighting back</h2>"
        "<p class='meaning'><b>What this means:</b> points you take "
        "from clearly winning and clearly losing positions. "
        "<b>What to do:</b> whichever is lower is usually the cheaper "
        "points to win back.</p><table>"
        "<tr><th>Situation</th><th>Based on (games)</th><th>W/D/L</th>"
        "<th>Points per 100 games</th></tr>"
        f"<tr><td>Clearly winning at some point — closing out</td>"
        f"<td>{conv['games']}</td>"
        f"<td>{conv['wins']}/{conv['draws']}/{conv['losses']}</td>"
        f"<td>{_fmt(conv['score_pct'])}</td></tr>"
        f"<tr><td>Clearly losing at some point — fighting back</td>"
        f"<td>{save['games']}</td>"
        f"<td>{save['wins']}/{save['draws']}/{save['losses']}</td>"
        f"<td>{_fmt(save['score_pct'])}</td></tr></table>"
    )
    for name, buckets in summary["sections"].items():
        if not buckets:
            continue
        parts.append(f"<h2>{_TITLES.get(name, name)}</h2>")
        if name == "by_phase":
            parts.append("<p class='meaning'><b>What this means:</b> "
                         "where in the game your moves give away the "
                         "most. <b>What to do:</b> budget your thinking "
                         "time for that phase.</p>")
        parts.append("<table>")
        parts.append(
            "<tr><th>Group</th><th>Based on (moves)</th><th>Games</th>"
            "<th>Average move quality (lower is better)</th>"
            "<th>Winning chances given away per move</th>"
            "<th>Move accuracy estimate</th>"
            "<th>Big slips /100 moves</th>"
            "<th>Slips + mistakes /100 moves</th>"
            "<th>Blunders/mistakes/inaccuracies</th></tr>"
        )
        parts.extend(_row(b) for b in buckets)
        parts.append("</table>")
    if summary.get("motifs"):
        parts.extend(_motif_section(summary["motifs"]))
    if summary["worst_blunders"]:
        parts.append("<h2>Your biggest slips — and what they teach</h2>"
                     "<p class='meaning'>Every strong player has these. "
                     "We look at them to find the pattern, not to dwell "
                     "on them.</p><table>")
        parts.append(
            "<tr><th>Move</th><th>Phase</th>"
            "<th>Winning chances before → after</th>"
            "<th>Chances lost</th><th>Pattern</th><th>Clock</th>"
            "<th>Game</th><th>Position (FEN)</th></tr>"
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
                f"<td>{r['win_loss_pp']}</td>"
                f"<td>{html.escape(r.get('primary_motif') or '—')}"
                + (f" ({html.escape(r['primary_direction'])})"
                   if r.get("primary_direction") else "")
                + f"</td><td>{clock}</td><td>{link}</td>"
                f"<td style='text-align:left;font-size:.78rem'>"
                f"{html.escape(r['fen_before'])}</td></tr>"
            )
        parts.append("</table>")
    t = summary["thresholds_pp"]
    parts.append(render_glossary_html())
    parts.append(
        "<p class='note'>How the labels work: a blunder drops your "
        f"winning chances by {t['blunder']:.0f}+ points, a mistake by "
        f"{t['mistake']:.0f}+, an inaccuracy by {t['inaccuracy']:.0f}+. "
        "Average move quality caps extreme evaluations so one mate "
        "swing can't dominate. Move accuracy is an estimate and won't "
        "match Chess.com's number. ⚠ means based on under 100 moves: "
        "a hint, not a verdict. Time-of-day patterns are correlations, "
        "not causes.</p></body></html>"
    )
    return "\n".join(parts)
