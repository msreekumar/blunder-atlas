"""The personal-space dashboard: one self-contained HTML page.

Profile header, journey timeline of dated snapshots, progress deltas
(latest vs previous, honest when there is only one snapshot), latest
diagnosis, current coaching plan, and drill-queue summary. Same
visual language as the other reports; no external assets.
"""
from __future__ import annotations

import html
from datetime import date

from .coach import (coach_summary, metric_label, render_coach_html,
                    render_glossary_html)
from .archetype import archetype_for_summary, render_archetype_html
from .funstats import render_fun_stats_html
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
.up{color:#9fd07a}.down{color:#e3b341}.flat{color:#b8ab90}
.coach{border-color:#7fae5a}.coach h3{margin:.8rem 0 .3rem}
.strengths-h{color:#9fd07a}.focus-h{color:#e3b341}
.principles-h{color:#e3b341}.principle-why{color:#d8cdb4}
.accountability{background:#2b261e;border-radius:8px;padding:.7rem 1rem}
.kpi .meaning{color:#b8ab90;font-size:.82rem;display:block;margin-top:.25rem}
.glossary dt{margin-top:.7rem}.glossary dd{margin:.15rem 0 0 0;color:#d8cdb4}
.meaning{color:#b8ab90;font-size:.9rem}
.note{color:#b8ab90;font-size:.88rem}
.kpis{display:flex;gap:1rem;flex-wrap:wrap}
.kpi{background:#2b261e;border-radius:8px;padding:.7rem 1rem;min-width:130px}
.kpi b{font-size:1.35rem;display:block}
ul{margin:.4rem 0;padding-left:1.2rem}
.archetype{border-color:#d9a441}
.archetype-title{font-size:1.8rem;font-weight:800;margin:.2rem 0}
.axis-row{display:grid;grid-template-columns:118px 1fr 2.4rem;gap:.7rem;
align-items:center;margin:.55rem 0}
.axis-label{font-weight:800}.axis-bar{min-width:0;height:16px}
.axis-evidence{margin:.1rem 0 .55rem 118px;padding-left:.7rem}
.share-text{white-space:pre-wrap;background:#2b261e;border-radius:8px;
padding:.9rem 1rem;font-family:inherit}
@media (max-width:640px){.axis-row{grid-template-columns:96px 1fr 2.2rem}
.axis-evidence{margin-left:0;padding-left:0}}
"""

def _metric_label(metric: str) -> str:
    return metric_label(metric)


def _fmt(value) -> str:
    if value is None:
        return "—"
    return f"{value:.2f}".rstrip("0").rstrip(".") \
        if isinstance(value, float) else str(value)


def render_space_html(profile: dict, games_count: int,
                      ratings: dict, snapshots: list[dict],
                      plan: dict | None, drills: list[dict],
                      fun_stats: dict | None = None,
                      archetype: dict | None = None) -> str:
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
    kpis = [f"<div class='kpi'><b>{games_count:,}</b>games stored"
            "<span class='meaning'>your journey so far, all in one place</span></div>",
            f"<div class='kpi'><b>{len(snapshots)}</b>check-ins"
            "<span class='meaning'>dated reviews we can compare over time</span></div>",
            f"<div class='kpi'><b>{len(drills)}</b>drills ready"
            "<span class='meaning'>positions from your own games</span></div>"]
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

    # coach summary first: strengths, one focus, this week, accountability
    layer0_snaps = [s for s in snapshots if s["kind"] == "layer0"]
    engine_snaps_all = [s for s in snapshots
                        if s["kind"] in ("engine", "motifs")]
    summary = coach_summary(
        layer0_snaps[-1]["payload"] if layer0_snaps else None,
        engine_snaps_all[-1]["payload"] if engine_snaps_all else None,
        plan)
    parts.append(render_coach_html(summary))
    if fun_stats is None:
        fun_snaps = [s for s in snapshots if s["kind"] == "funstats"]
        fun_stats = fun_snaps[-1]["payload"] if fun_snaps else None
    parts.append(render_fun_stats_html(fun_stats))
    if archetype is None and layer0_snaps:
        # Summary-only fallback (move-length/opening-variety signals
        # need raw games; the CLI passes the full computation).
        engine_payload = (engine_snaps_all[-1]["payload"]
                          if engine_snaps_all else None)
        archetype = archetype_for_summary(
            layer0_snaps[-1]["payload"], fun_stats, engine_payload)
    parts.append(render_archetype_html(
        archetype, fun_stats, profile.get("display_name")))

    # progress
    rows = progress_rows(snapshots)
    parts.append("<div class='card'><h2>Progress</h2>"
                 "<p class='meaning'><b>What this means:</b> each check-in "
                 "is dated, so this becomes your trend line. "
                 "<b>What to do:</b> just keep playing and training — "
                 "we compare at the re-test.</p>")
    if not rows:
        parts.append("<p>No snapshots yet — run an analysis to start "
                     "the journey.</p>")
    else:
        if all(r["delta"] is None for r in rows):
            parts.append("<p class='note'>First check-in banked — "
                         "that's the baseline everything gets measured "
                         "against. Come back after the re-test date and "
                         "this table shows what actually moved.</p>")
        parts.append("<table><tr><th>Measure</th><th>Latest</th>"
                     "<th>Previous</th><th>Change</th>"
                     "<th>Based on</th><th>As of</th></tr>")
        for r in rows:
            if r["delta"] is None:
                delta = "<span class='flat'>—</span>"
            else:
                cls = {"improved": "up", "worse": "down"}.get(
                    r["direction"], "flat")
                word = {"improved": "moving the right way",
                        "worse": "needs attention"}.get(
                            r["direction"], r["direction"] or "")
                delta = (f"<span class='{cls}'>{r['delta']:+.2f} "
                         f"{esc(word)}</span>")
            parts.append(
                f"<tr><td>{esc(_metric_label(r['metric']))}</td>"
                f"<td>{_fmt(r['latest'])}</td>"
                f"<td>{_fmt(r['previous'])}</td><td>{delta}</td>"
                f"<td>{r['n'] if r['n'] is not None else '—'}</td>"
                f"<td>{esc(r['as_of'])}</td></tr>")
        parts.append("</table>")
    parts.append("</div>")

    # journey timeline
    parts.append("<div class='card'><h2>Your journey</h2>"
                 "<p class='meaning'><b>What this means:</b> every "
                 "review, dated. Progress is a film, not a photograph.</p>")
    if snapshots:
        parts.append("<table><tr><th>Date</th><th>Check-in</th>"
                     "<th>What we looked at</th><th>Games</th></tr>")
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
        parts.append("<div class='card'><h2>Latest diagnosis</h2>"
                     "<p class='meaning'><b>What this means:</b> the "
                     "tactics that show up most in your games. "
                     "<b>What to do:</b> the plan below turns the top "
                     "one into drills.</p>")
        for direction in ("allowed", "missed"):
            top = [r for r in motifs.get(direction) or []
                   if r["motif"] != "other"][:4]
            if top:
                items = ", ".join(
                    f"{MOTIF_LABELS.get(r['motif'], r['motif'])} "
                    f"{r['tagged']} times (about "
                    f"{r['per_100_moves']:.1f} per 100 moves)"
                    for r in top)
                verb = ("Tactics you let in" if direction == "allowed"
                        else "Tactics that were there for you")
                parts.append(f"<p><b>{verb}:</b> {esc(items)}</p>")
        conv, save = payload.get("conversion") or {}, payload.get("save") or {}
        if conv.get("games"):
            parts.append(
                f"<p>Closing out: {conv['score_pct']:.1f} points per "
                f"100 clearly-winning games, based on {conv['games']} "
                f"games"
                + (f" · fighting back: {save['score_pct']:.1f} points "
                   f"per 100 clearly-losing games, based on "
                   f"{save['games']} games" if save.get("games") else "")
                + ".</p>")
        parts.append("<p class='note'>Motif labels are heuristic board "
                     "geometry, not ground truth; the unclassified "
                     "share is in the full report.</p></div>")

    # plan
    plan_title = ("Your plan until " + str(plan.get("retest_date"))
                  if plan and plan.get("retest_date") else "Your plan")
    parts.append(f"<div class='card'><h2>{esc(plan_title)}</h2>"
                 "<p class='meaning'><b>What this means:</b> one focus, "
                 "small weekly actions, and a date where we check "
                 "together. <b>What to do:</b> tick these off as you "
                 "go — consistency beats intensity.</p>")
    if not plan:
        parts.append("<p>No plan yet — run "
                     "<code>blunder-atlas plan</code>.</p>")
    else:
        parts.append(f"<p class='note'>{esc(plan.get('framing', ''))} "
                     f"We re-test on "
                     f"{esc(str(plan.get('retest_date', '')))} — same "
                     f"measures, fresh games.</p>")
        for key, title in (("primary_focus", "Your one focus"),
                           ("secondary_focus", "Also worth a look")):
            focus = plan.get(key)
            if focus:
                parts.append(
                    f"<p><b>{title}: {esc(focus['title'])}</b><br>"
                    f"{esc(focus['evidence'])}<br>{esc(focus['action'])}</p>")
        principles = plan.get("principles") or {}
        chosen = ([principles["primary"]]
                  if principles.get("primary") else []) \
            + (principles.get("supporting") or [])
        if chosen:
            parts.append("<h3>Thinking principles for your game</h3>"
                         "<ul class='principles'>")
            for item in chosen:
                label = ("Start here" if item["role"] == "primary"
                         else "Also train")
                parts.append(
                    f"<li><b>{label}: {esc(item['name'])}.</b> "
                    f"<i>{esc(item['question'])}</i> "
                    f"{esc(item['why'])}</li>")
            parts.append("</ul>")
            parts.append(f"<p class='note'>"
                         f"{esc(principles['attribution'])}</p>")
        if plan.get("drill_quotas"):
            parts.append("<h3>This week — drills</h3><ul class='actions'>")
            for q in plan["drill_quotas"]:
                parts.append(f"<li>☐ {q['drills_per_week']} drills — "
                             f"{esc(q['focus'])} "
                             f"({esc(q['evidence'])})</li>")
            parts.append("</ul>")
        if plan.get("opening_repairs"):
            parts.append("<h3>This week — one opening repair</h3><ul class='actions'>")
            for r in plan["opening_repairs"]:
                parts.append(f"<li>☐ <b>{esc(r['opening'])}</b> — "
                             f"{esc(r['evidence'])}. "
                             f"{esc(r['action'])}</li>")
            parts.append("</ul>")
        if plan.get("session_rules"):
            parts.append("<h3>Session rules that protect your points</h3><ul class='actions'>")
            for r in plan["session_rules"]:
                parts.append(f"<li>☐ {esc(r['rule'])} "
                             f"({esc(r['evidence'])})</li>")
            parts.append("</ul>")
        if plan.get("pre_move_checklist"):
            parts.append("<h3>Your pre-move check</h3>"
                         "<p class='meaning'>One breath, then these "
                         "questions. That's the whole habit.</p><ol>")
            for item in plan["pre_move_checklist"]:
                parts.append(f"<li>{esc(item)}</li>")
            parts.append("</ol>")
        if plan.get("targets"):
            parts.append("<h3>What progress will look like</h3><ul>")
            for t in plan["targets"]:
                unit = ("points per 100 games" if t["unit"] == "%"
                        else t["unit"])
                parts.append(
                    f"<li>{esc(_metric_label(t['metric']))}: from "
                    f"about {_fmt(t['from'])} to {_fmt(t['to'])} "
                    f"{esc(unit)} ({esc(t['evidence'])})</li>")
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
    parts.append("<div class='card'><h2>Your drills</h2>"
                 "<p class='meaning'><b>What this means:</b> positions "
                 "from your own games, scheduled so the ones you miss "
                 "come back. <b>What to do:</b> clear the due ones in "
                 "short sessions.</p>")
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
    parts.append(render_glossary_html())
    parts.append("<p class='note'>Patterns are correlations, not "
                 "causes — and every number says how many games or "
                 "moves it is based on. Your data lives in a local "
                 "database and exports on demand. Small, steady "
                 "sessions beat heroic ones. See you at the "
                 "re-test.</p></body></html>")
    return "\n".join(parts)
