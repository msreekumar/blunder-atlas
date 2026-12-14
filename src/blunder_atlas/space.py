"""The personal-space dashboard: one self-contained HTML page.

Profile header, journey timeline of dated snapshots, progress deltas
(latest vs previous, honest when there is only one snapshot), latest
diagnosis, current coaching plan, and drill-queue summary. Same
visual language as the other reports; no external assets.
"""
from __future__ import annotations

import html
from datetime import date

from .plan import MOTIF_LABELS
from .profile import progress_rows

_CSS = """
body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:920px;
padding:0 1rem;color:#f2ead9;background:#171512}
h1{margin-bottom:.1rem}.sub{color:#b8ab90;margin-top:0}
.card{background:#221e18;border:1px solid #3a332a;border-radius:10px;
padding:1rem 1.2rem;margin:1rem 0}
table{border-collapse:collapse;width:100%;margin:.5rem 0}
th,td{border-bottom:1px solid #3a332a;padding:.35rem .6rem;text-align:right;
font-size:.92rem}
th:first-child,td:first-child{text-align:left}
.bar{background:#3a332a;height:.7rem;min-width:110px;position:relative;
border-radius:3px}
.bar>i{position:absolute;inset:0 auto 0 0;background:#7fae5a;border-radius:3px}
.up{color:#9fd07a}.down{color:#e08a7a}.flat{color:#b8ab90}
.note{color:#b8ab90;font-size:.88rem}
.kpis{display:flex;gap:1rem;flex-wrap:wrap}
.kpi{background:#2b261e;border-radius:8px;padding:.7rem 1rem;min-width:130px}
.kpi b{font-size:1.35rem;display:block}
ul{margin:.4rem 0;padding-left:1.2rem}
"""

_METRIC_LABELS = {
    "score_pct": "Score %",
    "elo_residual_pp": "Score vs Elo expectation (pp)",
    "acpl": "ACPL",
    "blunders_per_100": "Blunders / 100 moves",
    "accuracy_est": "Accuracy estimate %",
    "conversion_pct": "Conversion (≥+2.00 → score %)",
    "save_pct": "Save rate (≤−2.00 → score %)",
}


def _metric_label(metric: str) -> str:
    if metric in _METRIC_LABELS:
        return _METRIC_LABELS[metric]
    for direction in ("allowed", "missed"):
        prefix = f"{direction}_"
        if metric.startswith(prefix) and metric.endswith("_per_100"):
            motif = metric[len(prefix):-len("_per_100")]
            return (f"{direction.capitalize()} "
                    f"{MOTIF_LABELS.get(motif, motif)} / 100 moves")
    return metric


def _fmt(value) -> str:
    if value is None:
        return "—"
    return f"{value:.2f}".rstrip("0").rstrip(".") \
        if isinstance(value, float) else str(value)


def render_space_html(profile: dict, games_count: int,
                      ratings: dict, snapshots: list[dict],
                      plan: dict | None, drills: list[dict]) -> str:
    esc = html.escape
    name = profile["display_name"]
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>Blunder Atlas — {esc(name)}'s space</title>",
        f"<style>{_CSS}</style></head><body>",
        "<h1>♞ Blunder Atlas</h1>",
        f"<p class='sub'>{esc(name)} · your personal chess coach, "
        "trained on your own games</p>",
    ]
    # header KPIs
    kpis = [f"<div class='kpi'><b>{games_count}</b>games stored</div>",
            f"<div class='kpi'><b>{len(snapshots)}</b>snapshots</div>",
            f"<div class='kpi'><b>{len(drills)}</b>drills in queue</div>"]
    for tc in ("rapid", "blitz", "bullet", "classical", "daily"):
        if tc in ratings:
            kpis.append(f"<div class='kpi'><b>{ratings[tc]['rating']}</b>"
                        f"{tc} rating ({esc(ratings[tc]['source'])}, "
                        f"as of {esc(str(ratings[tc]['as_of']))})</div>")
    parts.append("<div class='kpis'>" + "".join(kpis) + "</div>")
    parts.append(f"<p class='note'>Sources: "
                 f"{esc(', '.join(profile.get('sources') or []))} · "
                 "local database only, no credentials stored, "
                 "export anytime.</p>")

    # progress
    rows = progress_rows(snapshots)
    parts.append("<div class='card'><h2>Progress</h2>")
    if not rows:
        parts.append("<p>No snapshots yet — run an analysis to start "
                     "the journey.</p>")
    else:
        if all(r["delta"] is None for r in rows):
            parts.append("<p class='note'>First snapshot banked. "
                         "Deltas appear at the next review — come back "
                         "after the re-test date and this table becomes "
                         "your trend line.</p>")
        parts.append("<table><tr><th>Metric</th><th>Latest</th>"
                     "<th>Previous</th><th>Delta</th><th>n</th>"
                     "<th>As of</th></tr>")
        for r in rows:
            if r["delta"] is None:
                delta = "<span class='flat'>—</span>"
            else:
                cls = {"improved": "up", "worse": "down"}.get(
                    r["direction"], "flat")
                delta = (f"<span class='{cls}'>{r['delta']:+.2f} "
                         f"{esc(r['direction'] or '')}</span>")
            parts.append(
                f"<tr><td>{esc(_metric_label(r['metric']))}</td>"
                f"<td>{_fmt(r['latest'])}</td>"
                f"<td>{_fmt(r['previous'])}</td><td>{delta}</td>"
                f"<td>{r['n'] if r['n'] is not None else '—'}</td>"
                f"<td>{esc(r['as_of'])}</td></tr>")
        parts.append("</table>")
    parts.append("</div>")

    # journey timeline
    parts.append("<div class='card'><h2>Journey</h2>")
    if snapshots:
        parts.append("<table><tr><th>Date</th><th>Kind</th><th>Label</th>"
                     "<th>Games</th></tr>")
        for s in snapshots:
            parts.append(
                f"<tr><td>{esc(s['created_at'][:10])}</td>"
                f"<td>{esc(s['kind'])}</td>"
                f"<td>{esc(s.get('label') or '')}</td>"
                f"<td>{s.get('games_count') or '—'}</td></tr>")
        parts.append("</table>")
    else:
        parts.append("<p>No snapshots yet.</p>")
    parts.append("</div>")

    # latest diagnosis (motifs/engine headline)
    engine_snaps = [s for s in snapshots if s["kind"] in ("engine", "motifs")]
    if engine_snaps:
        payload = engine_snaps[-1]["payload"]
        motifs = payload.get("motifs") or {}
        parts.append("<div class='card'><h2>Latest diagnosis</h2>")
        for direction in ("allowed", "missed"):
            top = [r for r in motifs.get(direction) or []
                   if r["motif"] != "other"][:4]
            if top:
                items = ", ".join(
                    f"{MOTIF_LABELS.get(r['motif'], r['motif'])} "
                    f"{r['tagged']} ({r['per_100_moves']:.2f}/100)"
                    for r in top)
                parts.append(f"<p><b>{direction.capitalize()}:</b> "
                             f"{esc(items)}</p>")
        conv, save = payload.get("conversion") or {}, payload.get("save") or {}
        if conv.get("games"):
            parts.append(
                f"<p>Conversion {conv['score_pct']:.1f}% "
                f"(n={conv['games']} games reaching ≥+2.00)"
                + (f" · save {save['score_pct']:.1f}% "
                   f"(n={save['games']})" if save.get("games") else "")
                + "</p>")
        parts.append("<p class='note'>Motif labels are heuristic board "
                     "geometry, not ground truth; the unclassified "
                     "share is in the full report.</p></div>")

    # plan
    parts.append("<div class='card'><h2>Coaching plan</h2>")
    if not plan:
        parts.append("<p>No plan yet — run "
                     "<code>blunder-atlas plan</code>.</p>")
    else:
        parts.append(f"<p class='note'>{esc(plan.get('framing', ''))} "
                     f"Created {esc(str(plan.get('created', '')))}, "
                     f"re-test {esc(str(plan.get('retest_date', '')))}.</p>")
        for key, title in (("primary_focus", "Primary focus"),
                           ("secondary_focus", "Secondary focus")):
            focus = plan.get(key)
            if focus:
                parts.append(
                    f"<p><b>{title}: {esc(focus['title'])}</b><br>"
                    f"{esc(focus['evidence'])}<br>{esc(focus['action'])}</p>")
        if plan.get("drill_quotas"):
            parts.append("<h3>Drill quotas</h3><ul>")
            for q in plan["drill_quotas"]:
                parts.append(f"<li>{q['drills_per_week']}/week — "
                             f"{esc(q['focus'])} "
                             f"({esc(q['evidence'])})</li>")
            parts.append("</ul>")
        if plan.get("opening_repairs"):
            parts.append("<h3>Opening repairs</h3><ul>")
            for r in plan["opening_repairs"]:
                parts.append(f"<li><b>{esc(r['opening'])}</b> — "
                             f"{esc(r['evidence'])}. "
                             f"{esc(r['action'])}</li>")
            parts.append("</ul>")
        if plan.get("session_rules"):
            parts.append("<h3>Session rules</h3><ul>")
            for r in plan["session_rules"]:
                parts.append(f"<li>{esc(r['rule'])} "
                             f"({esc(r['evidence'])})</li>")
            parts.append("</ul>")
        if plan.get("pre_move_checklist"):
            parts.append("<h3>Pre-move checklist</h3><ol>")
            for item in plan["pre_move_checklist"]:
                parts.append(f"<li>{esc(item)}</li>")
            parts.append("</ol>")
        if plan.get("targets"):
            parts.append("<h3>Targets by re-test</h3><ul>")
            for t in plan["targets"]:
                parts.append(
                    f"<li>{esc(_metric_label(t['metric']))}: "
                    f"{_fmt(t['from'])} → {_fmt(t['to'])} "
                    f"{esc(t['unit'])} ({esc(t['evidence'])})</li>")
            parts.append("</ul>")
        for step in plan.get("missing_data_steps") or []:
            parts.append(f"<p class='note'>Next data step: {esc(step)}</p>")
    parts.append("</div>")

    # drill queue
    due = 0
    today = date.today().isoformat()
    for d in drills:
        srs = d.get("srs") or {}
        if not srs.get("due") or srs["due"] <= today:
            due += 1
    parts.append("<div class='card'><h2>Drill queue</h2>")
    if drills:
        from collections import Counter
        mix = Counter(f"{d['direction']} {d['motif']}" for d in drills)
        parts.append(f"<p>{len(drills)} drills stored, {due} due today. "
                     "Mix: " + esc(", ".join(
                         f"{k} {v}" for k, v in sorted(mix.items())))
                     + ".</p>")
    else:
        parts.append("<p>No drills yet — generate them from a motif "
                     "run (<code>engine --motifs --drills</code>).</p>")
    parts.append("</div>")
    parts.append("<p class='note'>Correlations are labeled as "
                 "correlations. Every number carries its n. "
                 "Your data lives in a local SQLite database and "
                 "exports to JSON on demand.</p></body></html>")
    return "\n".join(parts)
