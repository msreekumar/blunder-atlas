"""Self-contained HTML report: inline CSS, no external assets."""
from __future__ import annotations

import html

from .coach import (coach_summary, render_coach_html,
                    render_glossary_html)

_TITLES = {
    "overall": "The headline",
    "by_hour": "Points by hour of day",
    "by_daypart_vs_expected": "When you play best — better/worse than expected",
    "by_daypart_time_class": "Time of day within each format (based on 50+ games)",
    "by_weekday": "Points by weekday",
    "by_color": "White vs Black",
    "by_time_class": "By format (rapid, blitz, bullet)",
    "by_opening": "Openings that suit you — and ones to repair",
    "by_opponent_rating": "Against stronger and weaker opponents",
    "by_termination": "How your games end",
    "by_session_position": "Game 1, 2, 3… of a sitting",
    "after_previous": "After a win, draw or loss — the tilt check",
}

_CSS = """
body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:880px;
padding:0 1rem;color:#1a1a1a;background:#fafafa}
h1{margin-bottom:.2rem} .sub{color:#555;margin-top:0}
table{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem;background:#fff}
th,td{border:1px solid #ddd;padding:.35rem .6rem;text-align:right;font-size:.92rem}
th:first-child,td:first-child{text-align:left}
.bar{background:#e8e8e8;height:.7rem;min-width:120px;position:relative}
.bar>i{position:absolute;inset:0 auto 0 0;background:#4a7c59}
.small{color:#b26a00;font-weight:600}
.card{background:#fff;border:1px solid #ddd;border-radius:10px;padding:1rem 1.2rem;margin:1rem 0}
.coach{border-color:#7fae5a}.strengths-h{color:#3d6b2e}.focus-h{color:#9a6b12}
.accountability{background:#f3efe4;border-radius:8px;padding:.7rem 1rem}
.meaning{color:#555;font-size:.92rem}
.glossary dt{margin-top:.7rem}.glossary dd{margin:.15rem 0 0 0;color:#333}
.note{color:#555;font-size:.88rem}
"""


def _row(b: dict) -> str:
    flag = (' <span class="small" title="based on few games — '
            'treat as a hint">⚠</span>') if b["small_sample"] else ""
    if b.get("expected_pct") is not None and b.get("residual_pp") is not None:
        expected = (f"<td>{b['expected_pct']:.1f}</td>"
                    f"<td>{b['residual_pp']:+.1f}</td>")
    else:
        expected = "<td>—</td><td>—</td>"
    return (
        f"<tr><td>{html.escape(b['label'])}{flag}</td><td>{b['n']}</td>"
        f"<td>{b['wins']}/{b['draws']}/{b['losses']}</td>"
        f"<td>{b['score_pct']:.1f}</td>"
        f"<td>{b['ci_low']:.1f}–{b['ci_high']:.1f}</td>"
        + expected
        + f'<td><div class="bar"><i style="width:{b["score_pct"]:.0f}%"></i></div></td></tr>'
    )


_MEANINGS = {
    "by_daypart_vs_expected": "Positive means you take more points than "
        "the ratings predicted in that window. What to do: put rated "
        "games in your strong window; protect the weak one with a stop rule.",
    "by_opening": "What to do: keep trusting the top lines; repair one "
        "idea in a leaking line, not a whole repertoire.",
    "after_previous": "What to do: if the after-a-loss line holds up, "
        "tilt is not your problem. If it drops, a two-loss stop rule "
        "earns its keep.",
    "by_termination": "What this means: how games actually finish — "
        "useful context, not a grade.",
}


def render_html(summary: dict, player_label: str) -> str:
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>Blunder Atlas — {html.escape(player_label)}</title>",
        f"<style>{_CSS}</style></head><body>",
        f"<h1>Blunder Atlas</h1><p class='sub'>{html.escape(player_label)} · "
        f"based on {summary['games']:,} games · times in "
        f"{html.escape(summary['timezone'])} · your personal chess "
        f"coach, trained on your own games</p>",
        render_coach_html(coach_summary(summary)),
    ]
    if summary.get("mean_player_accuracy") is not None:
        parts.append(
            f"<p>Average move accuracy (Chess.com's measure): "
            f"{summary['mean_player_accuracy']}, based on "
            f"{summary['accuracy_games']:,} games that report it.</p>"
        )
    for name, buckets in summary["sections"].items():
        if not buckets:
            continue
        parts.append(f"<h2>{_TITLES.get(name, name)}</h2>")
        if name in _MEANINGS:
            parts.append(f"<p class='meaning'>{_MEANINGS[name]}</p>")
        parts.append("<table>")
        parts.append(
            "<tr><th>Group</th><th>Based on (games)</th><th>W/D/L</th>"
            "<th>Points per 100 games</th><th>Likely range</th>"
            "<th>Expected points</th>"
            "<th>Better/worse than expected</th><th></th></tr>"
        )
        parts.extend(_row(b) for b in buckets)
        parts.append("</table>")
    parts.append(render_glossary_html())
    parts.append(
        "<p class='note'>Patterns are correlations, not causes — "
        "late-night games may differ in format or opponent strength, "
        "which is why the time-of-day tables compare you with what "
        "the ratings predicted. ⚠ means based on few games: a hint, "
        "not a verdict. Sessions are inferred from game end times "
        "with a 60-minute gap rule.</p></body></html>"
    )
    return "\n".join(parts)
