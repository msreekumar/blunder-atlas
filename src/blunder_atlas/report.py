"""Self-contained HTML report: inline CSS, no external assets."""
from __future__ import annotations

import html

_TITLES = {
    "overall": "Overall",
    "by_hour": "Score by hour of day",
    "by_daypart_vs_expected": "Score by daypart vs Elo expectation",
    "by_daypart_time_class": "Daypart within time class (n≥50) vs Elo expectation",
    "by_weekday": "Score by weekday",
    "by_color": "Score by color",
    "by_time_class": "Score by time class",
    "by_opening": "Score by opening (minimum sample applied)",
    "by_opponent_rating": "Score by opponent rating (relative)",
    "by_termination": "Score by how the game ended",
    "by_session_position": "Score by position in session",
    "after_previous": "Score after previous game (same session) — tilt check",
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
.note{color:#555;font-size:.88rem}
"""


def _row(b: dict) -> str:
    flag = ' <span class="small" title="small sample">⚠</span>' if b["small_sample"] else ""
    if b.get("expected_pct") is not None:
        expected = f"<td>{b['expected_pct']:.1f}%</td><td>{b['residual_pp']:+.1f}</td>"
    else:
        expected = "<td>—</td><td>—</td>"
    return (
        f"<tr><td>{html.escape(b['label'])}{flag}</td><td>{b['n']}</td>"
        f"<td>{b['wins']}/{b['draws']}/{b['losses']}</td>"
        f"<td>{b['score_pct']:.1f}%</td>"
        f"<td>{b['ci_low']:.1f}–{b['ci_high']:.1f}</td>"
        + expected
        + f'<td><div class="bar"><i style="width:{b["score_pct"]:.0f}%"></i></div></td></tr>'
    )


def render_html(summary: dict, player_label: str) -> str:
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>Blunder Atlas — {html.escape(player_label)}</title>",
        f"<style>{_CSS}</style></head><body>",
        f"<h1>Blunder Atlas</h1><p class='sub'>{html.escape(player_label)} · "
        f"{summary['games']} games · times in {html.escape(summary['timezone'])}</p>",
    ]
    if summary.get("mean_player_accuracy") is not None:
        parts.append(
            f"<p>Mean Chess.com accuracy: {summary['mean_player_accuracy']} "
            f"(over {summary['accuracy_games']} games that report it)</p>"
        )
    for name, buckets in summary["sections"].items():
        if not buckets:
            continue
        parts.append(f"<h2>{_TITLES.get(name, name)}</h2><table>")
        parts.append(
            "<tr><th>Bucket</th><th>n</th><th>W/D/L</th><th>Score%</th>"
            "<th>95% CI</th><th>Elo exp.</th><th>Residual pp</th><th></th></tr>"
        )
        parts.extend(_row(b) for b in buckets)
        parts.append("</table>")
    parts.append(
        "<p class='note'>Score% counts win=1, draw=0.5. Intervals are Wilson "
        "95% confidence intervals on the score proportion (an approximation "
        "when draws are present). ⚠ = small sample: treat as noise, not a "
        "finding. Correlations are not causes — e.g. late-night games may "
        "differ in time class or opponent strength — the daypart tables control for opponent rating via Elo expectation and split by time class. Sessions are inferred "
        "from game end times with a 60-minute gap rule.</p>"
        "</body></html>"
    )
    return "\n".join(parts)
