"""Player comparison — side-by-side strengths, weaknesses, similarities.

Given two players' Layer-0 summaries (and engine/motif summaries when
both exist locally), produce similarities (metrics within a stated
tolerance), differences (largest gaps, n for both, small-sample
flags), and per-player strength/weakness verdicts relative to each
other. No invented ratings; missing layers degrade honestly.
"""
from __future__ import annotations

import html

from .plan import MOTIF_LABELS
from .space import _CSS, _fmt

# metric -> (label, tolerance for "similar", lower_is_better)
_LAYER0_METRICS = [
    ("score_pct", "Score %", 2.0, False),
    ("white_score_pct", "Score % as White", 3.0, False),
    ("black_score_pct", "Score % as Black", 3.0, False),
    ("elo_residual_pp", "Score vs Elo expectation (pp)", 2.0, False),
    ("after_loss_pct", "Score % after a loss (tilt)", 3.0, False),
    ("mate_loss_share_pct", "Losses by checkmate %", 5.0, True),
]
_ENGINE_METRICS = [
    ("acpl", "ACPL", 5.0, True),
    ("blunders_per_100", "Blunders / 100 moves", 0.5, True),
    ("accuracy_est", "Accuracy estimate %", 1.0, False),
    ("conversion_pct", "Conversion (≥+2.00 → score %)", 5.0, False),
    ("save_pct", "Save rate (≤−2.00 → score %)", 5.0, False),
]


def _bucket(summary: dict | None, section: str,
            label: str | None = None) -> dict | None:
    rows = ((summary or {}).get("sections") or {}).get(section) or []
    if label is None:
        return rows[0] if rows else None
    return next((r for r in rows if r["label"] == label), None)


def _layer0_flat(summary: dict | None) -> dict[str, dict]:
    out: dict[str, dict] = {}
    overall = _bucket(summary, "overall")
    if overall:
        out["score_pct"] = {"value": overall["score_pct"],
                            "n": overall["n"],
                            "ci": (overall["ci_low"], overall["ci_high"])}
        if overall.get("residual_pp") is not None:
            out["elo_residual_pp"] = {"value": overall["residual_pp"],
                                      "n": overall["n"]}
        losses = overall["losses"]
        mate = _bucket(summary, "by_termination", "checkmated") or \
            _bucket(summary, "by_termination", "mate")
        if mate and losses:
            out["mate_loss_share_pct"] = {
                "value": round(100 * mate["n"] / losses, 1), "n": losses}
    for color in ("white", "black"):
        row = _bucket(summary, "by_color", color)
        if row:
            out[f"{color}_score_pct"] = {"value": row["score_pct"],
                                         "n": row["n"]}
    after = _bucket(summary, "after_previous", "after a L")
    if after:
        out["after_loss_pct"] = {"value": after["score_pct"],
                                 "n": after["n"]}
    return out


def _engine_flat(summary: dict | None) -> dict[str, dict]:
    out: dict[str, dict] = {}
    if not summary:
        return out
    overall = _bucket(summary, "overall")
    if overall:
        for key in ("acpl", "blunders_per_100", "accuracy_est"):
            out[key] = {"value": overall[key], "n": overall["moves"]}
    for name in ("conversion", "save"):
        block = summary.get(name) or {}
        if block.get("games"):
            out[f"{name}_pct"] = {"value": block["score_pct"],
                                  "n": block["games"]}
    motifs = summary.get("motifs") or {}
    for direction in ("allowed", "missed"):
        for row in motifs.get(direction) or []:
            if row["motif"] == "other":
                continue
            out[f"{direction}_{row['motif']}_per_100"] = {
                "value": row["per_100_moves"],
                "n": motifs.get("total_player_moves"),
                "label": (f"{direction.capitalize()} "
                          f"{MOTIF_LABELS.get(row['motif'], row['motif'])}"
                          " / 100 moves"),
                "tolerance": 0.2,
                "lower_better": True,
            }
    return out


def _compare_metrics(a: dict, b: dict, specs: list) -> list[dict]:
    rows = []
    for key, label, tolerance, lower_better in specs:
        if key not in a or key not in b:
            continue
        va, vb = a[key]["value"], b[key]["value"]
        gap = round(va - vb, 2)
        rows.append({
            "metric": key, "label": label,
            "a": va, "b": vb, "gap": gap,
            "n_a": a[key].get("n"), "n_b": b[key].get("n"),
            "similar": abs(gap) <= tolerance,
            "tolerance": tolerance,
            "better": None if abs(gap) <= tolerance else (
                "a" if (gap < 0) == lower_better else "b"),
            "small_sample": bool(
                (a[key].get("n") or 0) < 30
                or (b[key].get("n") or 0) < 30),
        })
    return rows


def head_to_head(games_a: list, name_a: str, name_b: str) -> dict | None:
    """Record from A's perspective in games where A faced B."""
    target = name_b.casefold()
    faced = [g for g in games_a if g.opponent.casefold() == target]
    if not faced:
        return None
    return {
        "games": len(faced),
        "a_wins": sum(g.result == "W" for g in faced),
        "draws": sum(g.result == "D" for g in faced),
        "b_wins": sum(g.result == "L" for g in faced),
        "a_score_pct": round(100 * sum(g.score for g in faced)
                             / len(faced), 1),
    }


def _openings(summary: dict | None) -> tuple[list[dict], list[dict]]:
    rows = [r for r in ((summary or {}).get("sections") or {})
            .get("by_opening") or [] if r["n"] >= 30]
    best = sorted(rows, key=lambda r: -r["score_pct"])[:3]
    worst = sorted(rows, key=lambda r: r["score_pct"])[:3]
    slim = lambda rs: [{"opening": r["label"],
                        "score_pct": r["score_pct"], "n": r["n"]}
                       for r in rs]
    return slim(best), slim(worst)


def _daypart(summary: dict | None) -> dict | None:
    rows = [r for r in ((summary or {}).get("sections") or {})
            .get("by_daypart_vs_expected") or []
            if r["n"] >= 100 and r.get("residual_pp") is not None]
    if not rows:
        return None
    best = max(rows, key=lambda r: r["residual_pp"])
    worst = min(rows, key=lambda r: r["residual_pp"])
    return {"best": {"label": best["label"],
                     "residual_pp": best["residual_pp"], "n": best["n"]},
            "worst": {"label": worst["label"],
                      "residual_pp": worst["residual_pp"],
                      "n": worst["n"]}}


def compare_players(name_a: str, layer0_a: dict | None,
                    engine_a: dict | None,
                    name_b: str, layer0_b: dict | None,
                    engine_b: dict | None,
                    games_a: list | None = None) -> dict:
    rows = _compare_metrics(_layer0_flat(layer0_a),
                            _layer0_flat(layer0_b), _LAYER0_METRICS)
    engine_rows: list[dict] = []
    if engine_a and engine_b:
        flat_a, flat_b = _engine_flat(engine_a), _engine_flat(engine_b)
        specs = list(_ENGINE_METRICS) + [
            (k, v["label"], v["tolerance"], v["lower_better"])
            for k, v in flat_a.items() if "label" in v]
        engine_rows = _compare_metrics(flat_a, flat_b, specs)
    all_rows = rows + engine_rows
    similarities = [r for r in all_rows if r["similar"]]
    differences = sorted([r for r in all_rows if not r["similar"]],
                         key=lambda r: -abs(r["gap"]) / r["tolerance"])
    verdicts = {"a_strengths": [], "a_weaknesses": [],
                "b_strengths": [], "b_weaknesses": []}
    for r in differences:
        if r["small_sample"]:
            continue
        if r["better"] == "a":
            verdicts["a_strengths"].append(r["label"])
            verdicts["b_weaknesses"].append(r["label"])
        elif r["better"] == "b":
            verdicts["b_strengths"].append(r["label"])
            verdicts["a_weaknesses"].append(r["label"])
    best_a, worst_a = _openings(layer0_a)
    best_b, worst_b = _openings(layer0_b)
    return {
        "player_a": name_a, "player_b": name_b,
        "metrics": rows,
        "engine_metrics": engine_rows,
        "engine_compared": bool(engine_a and engine_b),
        "similarities": similarities,
        "differences": differences,
        "verdicts": verdicts,
        "openings": {"a_best": best_a, "a_worst": worst_a,
                     "b_best": best_b, "b_worst": worst_b},
        "daypart": {"a": _daypart(layer0_a), "b": _daypart(layer0_b)},
        "time_class": {
            "a": _bucket_rows(layer0_a, "by_time_class"),
            "b": _bucket_rows(layer0_b, "by_time_class"),
        },
        "head_to_head": head_to_head(games_a or [], name_a, name_b),
        "note": ("Similar = within the stated tolerance for that "
                 "metric. Gaps carry n for both players; ⚠ rows are "
                 "small-sample and excluded from verdicts. Engine/"
                 "motif comparison only when both snapshots exist "
                 "locally — no fresh engine run is done for a "
                 "comparison."),
    }


def _bucket_rows(summary: dict | None, section: str) -> list[dict]:
    return [{"label": r["label"], "score_pct": r["score_pct"],
             "n": r["n"]}
            for r in ((summary or {}).get("sections") or {})
            .get(section) or []]


def render_compare_html(comp: dict) -> str:
    esc = html.escape
    a, b = comp["player_a"], comp["player_b"]
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>Blunder Atlas — {esc(a)} vs {esc(b)}</title>",
        f"<style>{_CSS}</style></head><body>",
        "<h1>♞ Blunder Atlas</h1>",
        f"<p class='sub'>{esc(a)} vs {esc(b)} · side by side, "
        "honestly</p>",
    ]
    h2h = comp.get("head_to_head")
    if h2h:
        parts.append(
            f"<div class='card'><h2>Head to head</h2><p>"
            f"{h2h['games']} imported games between them: "
            f"{esc(a)} {h2h['a_wins']}W / {h2h['draws']}D / "
            f"{h2h['b_wins']}L ({h2h['a_score_pct']:.1f}%).</p></div>")

    def table(title: str, rows: list[dict]) -> None:
        if not rows:
            return
        parts.append(f"<div class='card'><h2>{esc(title)}</h2><table>"
                     f"<tr><th>Metric</th><th>{esc(a)}</th>"
                     f"<th>{esc(b)}</th><th>Gap</th><th>n</th></tr>")
        for r in rows:
            flag = " ⚠" if r["small_sample"] else ""
            verdict = ("similar" if r["similar"] else
                       f"{a if r['better'] == 'a' else b} better")
            parts.append(
                f"<tr><td>{esc(r['label'])}{flag}</td>"
                f"<td>{_fmt(r['a'])}</td><td>{_fmt(r['b'])}</td>"
                f"<td>{r['gap']:+.2f} ({esc(verdict)})</td>"
                f"<td>{r['n_a']} / {r['n_b']}</td></tr>")
        parts.append("</table></div>")

    table("Patterns (Layer 0)", comp["metrics"])
    if comp["engine_compared"]:
        table("Engine & motifs", comp["engine_metrics"])
    else:
        parts.append("<div class='card'><h2>Engine & motifs</h2>"
                     "<p>Not compared — engine/motif snapshots must "
                     "exist locally for both players. No fresh engine "
                     "run is done for a comparison.</p></div>")

    parts.append("<div class='card'><h2>Similarities & differences</h2>")
    if comp["similarities"]:
        parts.append("<p><b>Similar:</b> " + esc(", ".join(
            f"{r['label']} ({_fmt(r['a'])} vs {_fmt(r['b'])})"
            for r in comp["similarities"])) + "</p>")
    if comp["differences"]:
        parts.append("<p><b>Biggest differences:</b> " + esc(", ".join(
            f"{r['label']} ({_fmt(r['a'])} vs {_fmt(r['b'])})"
            for r in comp["differences"][:5])) + "</p>")
    v = comp["verdicts"]
    for who, strengths, weaknesses in (
            (a, v["a_strengths"], v["a_weaknesses"]),
            (b, v["b_strengths"], v["b_weaknesses"])):
        parts.append(
            f"<p><b>{esc(who)}</b> — stronger: "
            f"{esc(', '.join(strengths) or '—')}; weaker: "
            f"{esc(', '.join(weaknesses) or '—')} "
            f"(relative to each other)</p>")
    parts.append("</div>")

    parts.append("<div class='card'><h2>Openings & rhythm</h2>")
    for who, key in ((a, "a"), (b, "b")):
        best = comp["openings"][f"{key}_best"]
        worst = comp["openings"][f"{key}_worst"]
        dp = comp["daypart"][key]
        tc = comp["time_class"][key]
        parts.append(f"<p><b>{esc(who)}</b></p><ul>")
        if best:
            parts.append("<li>Best: " + esc(", ".join(
                f"{o['opening']} {o['score_pct']:.1f}% (n={o['n']})"
                for o in best)) + "</li>")
        if worst:
            parts.append("<li>Leaking: " + esc(", ".join(
                f"{o['opening']} {o['score_pct']:.1f}% (n={o['n']})"
                for o in worst)) + "</li>")
        if dp:
            parts.append(
                f"<li>Best window {esc(dp['best']['label'])} "
                f"({dp['best']['residual_pp']:+.1f}pp, "
                f"n={dp['best']['n']}); worst "
                f"{esc(dp['worst']['label'])} "
                f"({dp['worst']['residual_pp']:+.1f}pp, "
                f"n={dp['worst']['n']})</li>")
        if tc:
            parts.append("<li>Time class: " + esc(", ".join(
                f"{t['label']} {t['score_pct']:.1f}% (n={t['n']})"
                for t in tc)) + "</li>")
        parts.append("</ul>")
    parts.append(f"</div><p class='note'>{esc(comp['note'])}</p>"
                 "</body></html>")
    return "\n".join(parts)
