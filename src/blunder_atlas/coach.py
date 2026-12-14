"""Coach-voice presentation helpers.

This module changes words, not numbers. It translates the technical
labels used by the metrics/engine layers into plain language and builds
a strengths-first summary from evidence already present in a diagnosis.
No generic praise: every strength below is gated on a real sample and
cites the number that earned it.
"""
from __future__ import annotations

import html

from .plan import MOTIF_LABELS
from .principles import select_principles

# Plain label -> what it means. Technical names live here (glossary),
# not as the primary label a player has to decode.
GLOSSARY = [
    ("Points scored",
     "Win = 1 point, draw = ½. 51.6 means 51.6 points per 100 games. "
     "Technical name: score %."),
    ("Better/worse than expected",
     "Points per 100 games above or below what the two ratings "
     "predicted. +9.3 means about 9 extra points per 100 games. "
     "Technical name: Elo residual (percentage points, pp)."),
    ("Likely range",
     "The range your true level most plausibly sits in, given how "
     "many games we saw. More games, narrower range. Technical "
     "name: 95% confidence interval (Wilson)."),
    ("Based on X games/moves",
     "How much evidence sits behind a number. Small samples are "
     "flagged ⚠ — treat them as a hint, not a verdict. Technical "
     "name: sample size (n)."),
    ("Average move quality",
     "How much the engine thinks you give away on a typical move, in "
     "centipawns (100 = one pawn). Lower is better. Rough, "
     "approximate guide only: under 30 is very clean, 30–60 is "
     "solid club chess, over 80 usually means several loose moves a "
     "game — and it depends heavily on time control and position "
     "type. Technical name: ACPL (average centipawn loss)."),
    ("Blunder / mistake / inaccuracy",
     "How much a move dropped your winning chances: a blunder drops "
     "them by 20+ points (say 70% to under 50%), a mistake by 10+, "
     "an inaccuracy by 5+. One move, one moment — a trainable "
     "pattern, not a character trait."),
    ("Winning chances",
     "The engine's estimate of how likely you are to win from a "
     "position, 0–100%. Technical name: win% (Lichess formula)."),
    ("Closing out / fighting back",
     "Closing out: points scored from games where you were clearly "
     "winning (engine +2 or better). Fighting back: points scored "
     "from games where you were clearly losing (−2 or worse). "
     "Technical names: conversion rate / save rate."),
]

METRIC_LABELS = {
    "score_pct": "Points scored (per 100 games)",
    "elo_residual_pp": "Better/worse than expected (points per 100 games)",
    "acpl": "Average move quality (lower is better)",
    "blunders_per_100": "Big slips per 100 moves (blunders)",
    "accuracy_est": "Move accuracy estimate",
    "conversion_pct": "Closing out winning positions (points per 100)",
    "save_pct": "Fighting back from losing positions (points per 100)",
}


def metric_label(metric: str) -> str:
    if metric in METRIC_LABELS:
        return METRIC_LABELS[metric]
    for direction in ("allowed", "missed"):
        prefix = f"{direction}_"
        if metric.startswith(prefix) and metric.endswith("_per_100"):
            motif = metric[len(prefix):-len("_per_100")]
            verb = "Letting in" if direction == "allowed" else "Missing"
            return (f"{verb} {MOTIF_LABELS.get(motif, motif)} "
                    f"(per 100 moves)")
    return metric.replace("_", " ")


def points(value) -> str:
    """51.6 -> '51.6 points per 100 games'."""
    return "—" if value is None else f"{value:.1f} points per 100 games"


def vs_expected(value) -> str:
    """+9.3 -> 'about 9 extra points per 100 games than ratings predicted'."""
    if value is None:
        return "—"
    if abs(value) < 0.05:
        return "right at what the ratings predicted"
    word = "extra" if value > 0 else "fewer"
    return (f"about {abs(value):.0f} {word} points per 100 games than "
            f"the ratings predicted ({value:+.1f})")


def based_on(n, unit: str = "games") -> str:
    return "" if n is None else f"based on {n:,} {unit}"


def _rows(summary: dict | None, section: str) -> list[dict]:
    if not summary:
        return []
    return (summary.get("sections") or {}).get(section) or []


def _first(summary: dict | None, section: str) -> dict | None:
    rows = _rows(summary, section)
    return rows[0] if rows else None


def find_strengths(layer0: dict | None, engine: dict | None,
                   limit: int = 4) -> list[dict]:
    """Genuine, number-backed strengths. Empty when data doesn't earn any."""
    found: list[tuple[float, str, str]] = []  # (rank, title, evidence)

    overall = _first(layer0, "overall")
    if overall and overall.get("residual_pp") is not None \
            and overall["residual_pp"] >= 1.0 and overall["n"] >= 100:
        found.append((overall["residual_pp"],
                      "You outscore your rating",
                      f"{points(overall['score_pct'])} — "
                      f"{vs_expected(overall['residual_pp'])}, "
                      f"{based_on(overall['n'])}."))

    dayparts = [r for r in _rows(layer0, "by_daypart_vs_expected")
                if r["n"] >= 100 and r.get("residual_pp") is not None]
    if dayparts:
        best = max(dayparts, key=lambda r: r["residual_pp"])
        if best["residual_pp"] >= 3.0:
            found.append((best["residual_pp"],
                          f"Your {best['label']} chess is genuinely strong",
                          f"{points(best['score_pct'])} in that window — "
                          f"{vs_expected(best['residual_pp'])}, "
                          f"{based_on(best['n'])}."))

    openings = [r for r in _rows(layer0, "by_opening") if r["n"] >= 50]
    if openings:
        best = max(openings, key=lambda r: r["score_pct"])
        if best["score_pct"] >= 55.0:
            found.append(((best["score_pct"] - 50) / 2,
                          f"{best['label']} suits you",
                          f"{points(best['score_pct'])} with it, "
                          f"{based_on(best['n'])}. Keep trusting it."))

    after = {r["label"]: r for r in _rows(layer0, "after_previous")}
    if overall and "after a L" in after:
        row = after["after a L"]
        if row["n"] >= 100 and row["score_pct"] >= overall["score_pct"] - 1.0:
            found.append((2.0,
                          "Losses don't tilt you",
                          f"After a loss you still score "
                          f"{points(row['score_pct'])} "
                          f"({based_on(row['n'])}), right at your overall "
                          f"{overall['score_pct']:.1f}. That steadiness is "
                          f"a real asset."))

    save = (engine or {}).get("save") or {}
    if save.get("games", 0) >= 30 and save.get("score_pct", 0) >= 30.0:
        found.append(((save["score_pct"] - 25) / 2,
                      "You fight back",
                      f"From clearly losing positions you still take "
                      f"{points(save['score_pct'])} "
                      f"({based_on(save['games'])}). Opponents have to "
                      f"actually finish you off."))

    phases = {r["label"]: r for r in _rows(engine, "by_phase")}
    overall_e = _first(engine, "overall")
    if phases and overall_e:
        for phase, title in (("opening", "Your opening play is clean"),
                             ("endgame", "Your endgame technique holds up")):
            row = phases.get(phase)
            if row and row["moves"] >= 500 \
                    and row["acpl"] <= overall_e["acpl"] - 10:
                found.append(((overall_e["acpl"] - row["acpl"]) / 5,
                              title,
                              f"Average move quality {row['acpl']:.0f} in "
                              f"the {phase} vs {overall_e['acpl']:.0f} "
                              f"overall (lower is better), "
                              f"{based_on(row['moves'], 'moves')}."))

    found.sort(key=lambda item: -item[0])
    return [{"title": title, "evidence": evidence}
            for _, title, evidence in found[:limit]]


def _focus_from_data(layer0: dict | None, engine: dict | None) -> dict | None:
    """One primary focus when no stored plan exists (demo/report)."""
    motifs = (engine or {}).get("motifs") or {}
    allowed = [r for r in motifs.get("allowed") or []
               if r["motif"] != "other" and r.get("tagged")]
    if allowed:
        top = max(allowed, key=lambda r: r["per_100_moves"])
        label = MOTIF_LABELS.get(top["motif"], top["motif"])
        moves = motifs.get("total_player_moves") or (engine or {}).get(
            "player_moves")
        return {
            "title": f"One focus: stop letting in {label}",
            "evidence": (f"It happened {top['tagged']} times — about "
                         f"{top['per_100_moves']:.1f} per 100 moves"
                         + (f", {based_on(moves, 'moves')}" if moves else "")
                         + ". That's a pattern, and patterns are "
                           "trainable."),
            "action": ("Before each move, one breath and one check: "
                       "what is en prise, and what forks or pins exist "
                       "after my move?"),
        }
    dayparts = [r for r in _rows(layer0, "by_daypart_vs_expected")
                if r["n"] >= 100 and r.get("residual_pp") is not None]
    if dayparts:
        worst = min(dayparts, key=lambda r: r["residual_pp"])
        best = max(dayparts, key=lambda r: r["residual_pp"])
        if worst["residual_pp"] <= -1.0:
            return {
                "title": f"One focus: protect your {worst['label']} window",
                "evidence": (f"In that window you score "
                             f"{vs_expected(worst['residual_pp'])} "
                             f"({based_on(worst['n'])}), while "
                             f"{best['label']} is your best chess "
                             f"({vs_expected(best['residual_pp'])}, "
                             f"{based_on(best['n'])}). Same player, "
                             f"different hour."),
                "action": ("Put your rated games in your strong window "
                           "where you can, and give the weak window a "
                           "hard stop. Small rule, real points."),
            }
    openings = [r for r in _rows(layer0, "by_opening") if r["n"] >= 30]
    if openings:
        worst = min(openings, key=lambda r: r["score_pct"])
        if worst["score_pct"] < 45.0:
            return {
                "title": f"One focus: repair {worst['label']}",
                "evidence": (f"{points(worst['score_pct'])} there, "
                             f"{based_on(worst['n'])}. One line, one "
                             f"idea to fix — not a whole repertoire."),
                "action": ("Look at your last five losses in it. Find "
                           "the first position you didn't understand. "
                           "Repair that one idea."),
            }
    return None


def coach_summary(layer0: dict | None, engine: dict | None = None,
                  plan: dict | None = None) -> dict:
    """Strengths first, one focus, this week's actions, accountability."""
    strengths = find_strengths(layer0, engine)
    focus = None
    actions: list[str] = []
    accountability = None
    if plan and plan.get("primary_focus"):
        pf = plan["primary_focus"]
        focus = {"title": f"One focus: {pf['title'].lower()}"
                 if pf["title"][:1].isupper() else pf["title"],
                 "evidence": pf.get("evidence", ""),
                 "action": pf.get("action", "")}
        for q in plan.get("drill_quotas") or []:
            actions.append(f"{q['drills_per_week']} drills this week — "
                           f"{q['focus']}. Short sessions count.")
        for rule in (plan.get("session_rules") or [])[:1]:
            actions.append(rule["rule"] + ".")
        for repair in (plan.get("opening_repairs") or [])[:1]:
            actions.append(f"One opening repair: {repair['opening']}. "
                           f"{repair['action']}")
        if plan.get("pre_move_checklist"):
            actions.append("Every training game, run the pre-move "
                           "check: " + " ".join(
                               plan["pre_move_checklist"][:2]))
        targets = plan.get("targets") or []
        target_text = ""
        if targets:
            t = targets[0]
            target_text = (f" First target: {metric_label(t['metric'])} "
                           f"from about {t['from']:.2f} to {t['to']:.2f} "
                           f"{t['unit']}.")
        accountability = (
            f"We re-test on {plan.get('retest_date', 'the re-test date')}. "
            f"Same measures, fresh games — that's how we'll know the "
            f"work is working.{target_text}")
    else:
        focus = _focus_from_data(layer0, engine)
        if focus:
            actions.append(focus["action"])
        dayparts = [r for r in _rows(layer0, "by_daypart_vs_expected")
                    if r["n"] >= 100 and r.get("residual_pp") is not None]
        if dayparts:
            best = max(dayparts, key=lambda r: r["residual_pp"])
            if best["residual_pp"] >= 3.0:
                actions.append(
                    f"Play more of your rated chess in your "
                    f"{best['label']} window — it's where your best "
                    f"chess already lives "
                    f"({vs_expected(best['residual_pp'])}, "
                    f"{based_on(best['n'])}).")
        accountability = (
            "Come back in about four weeks and run this again. Same "
            "measures, fresh games — progress you can actually see, "
            "not a vibe.")
    headline = ("Here's what I see — the good stuff first."
                if strengths else
                "Here's what I see in your games so far.")
    principles = (plan or {}).get("principles") or select_principles(
        engine, layer0)
    return {
        "headline": headline,
        "strengths": strengths,
        "focus": focus,
        "principles": principles,
        "weekly_actions": actions[:4],
        "accountability": accountability,
    }


def summary_text(summary: dict) -> str:
    """Plain-text coach summary (for quoting, CLI, tests)."""
    lines = [summary["headline"]]
    for s in summary["strengths"]:
        lines.append(f"Strength — {s['title']}. {s['evidence']}")
    if summary.get("focus"):
        f = summary["focus"]
        lines.append(f"{f['title']}. {f['evidence']} {f['action']}")
    principles = summary.get("principles") or {}
    chosen = ([principles["primary"]] if principles.get("primary")
              else []) + (principles.get("supporting") or [])
    for item in chosen:
        lines.append(f"Principle ({item['role']}) — {item['name']}. "
                     f"{item['question']} {item['why']}")
    if chosen:
        lines.append(principles["attribution"])
    elif principles.get("note"):
        lines.append(principles["note"])
    if summary.get("weekly_actions"):
        lines.append("This week: " + " ".join(summary["weekly_actions"]))
    if summary.get("accountability"):
        lines.append(summary["accountability"])
    return "\n".join(lines)


def render_coach_html(summary: dict) -> str:
    esc = html.escape
    parts = ["<section class='card coach' aria-label='Coach summary'>",
             f"<h2>💬 From your coach</h2><p>{esc(summary['headline'])}</p>"]
    if summary["strengths"]:
        parts.append("<h3 class='strengths-h'>What's already working</h3><ul>")
        for s in summary["strengths"]:
            parts.append(f"<li><b>{esc(s['title'])}.</b> "
                         f"{esc(s['evidence'])}</li>")
        parts.append("</ul>")
    if summary.get("focus"):
        f = summary["focus"]
        parts.append(f"<h3 class='focus-h'>{esc(f['title'])}</h3>"
                     f"<p>{esc(f['evidence'])}</p><p>{esc(f['action'])}</p>")
    principles = summary.get("principles") or {}
    chosen = ([principles["primary"]] if principles.get("primary")
              else []) + (principles.get("supporting") or [])
    parts.append("<h3 class='principles-h'>Thinking principles for "
                 "your game</h3>")
    if chosen:
        parts.append("<ul class='principles'>")
        for item in chosen:
            label = ("Start here" if item["role"] == "primary"
                     else "Also train")
            parts.append(
                f"<li><b>{esc(label)}: {esc(item['name'])}.</b> "
                f"<i>{esc(item['question'])}</i> "
                f"{esc(item['explanation'])} "
                f"<span class='principle-why'>{esc(item['why'])}</span>"
                f"</li>")
        parts.append("</ul>")
        parts.append(f"<p class='note'>{esc(principles['attribution'])}"
                     f"</p>")
    elif principles.get("note"):
        parts.append(f"<p>{esc(principles['note'])}</p>")
    if summary.get("weekly_actions"):
        parts.append("<h3>This week</h3><ul class='actions'>")
        for action in summary["weekly_actions"]:
            parts.append(f"<li>{esc(action)}</li>")
        parts.append("</ul>")
    if summary.get("accountability"):
        parts.append(f"<p class='accountability'>"
                     f"{esc(summary['accountability'])}</p>")
    parts.append("</section>")
    return "\n".join(parts)


def render_glossary_html() -> str:
    esc = html.escape
    items = "".join(
        f"<dt><b>{esc(term)}</b></dt><dd>{esc(definition)}</dd>"
        for term, definition in GLOSSARY)
    return ("<section class='card glossary'><h2>How to read these "
            "numbers</h2><p class='note'>Plain words first; the "
            "technical name is there if you want it.</p>"
            f"<dl>{items}</dl></section>")
