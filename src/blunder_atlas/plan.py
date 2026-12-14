"""Coaching-plan generator — rule-based, explainable, number-cited.

Input is the latest diagnosis (Layer-0 summary and, when available,
engine/motif summary). Output is a dated plan: primary/secondary
focus, drill quotas, opening repairs, session rules, a pre-move
checklist tailored to the top motifs, measurable targets, and a
re-test date. Every recommendation cites the number that triggered
it; missing layers produce "run this first" steps, never invented
numbers. Framing is thinking-system first (habits and checks over
memorization), in the spirit of GM Igor Smirnov.
"""
from __future__ import annotations

from datetime import date, timedelta

MOTIF_LABELS = {
    "hanging_piece": "hanging pieces",
    "fork": "forks",
    "pin": "pins",
    "skewer": "skewers",
    "discovered_attack": "discovered attacks",
    "back_rank_mate": "back-rank mates",
    "missed_mate": "missed mates",
    "allowed_mate": "allowed mates",
    "trapped_piece": "trapped pieces",
    "overloaded_defender": "overloaded defenders",
}

_CHECKLIST = {
    "hanging_piece": "What is en prise — mine and theirs — after my move?",
    "fork": "What forks (knight, pawn, queen) exist after my move?",
    "pin": "Is anything pinned, or about to be, on a line to my king/queen?",
    "skewer": "Are my king/queen/rook lined up on a file, rank or diagonal?",
    "discovered_attack": "What opens up if that piece moves — discovered checks/attacks?",
    "back_rank_mate": "Is my back rank covered, and does my king have luft?",
    "missed_mate": "Checks, captures, threats — is there a mate pattern?",
    "allowed_mate": "What are the opponent's checks after my move?",
    "trapped_piece": "Does every advanced piece still have a retreat square?",
    "overloaded_defender": "Which of my defenders is doing two jobs?",
}


def _rows(summary: dict | None, section: str) -> list[dict]:
    if not summary:
        return []
    return (summary.get("sections") or {}).get(section) or []


def _top_motif(engine: dict | None, direction: str) -> dict | None:
    rows = [r for r in ((engine or {}).get("motifs") or {}).get(direction)
            or [] if r["motif"] != "other" and r["tagged"] > 0]
    return max(rows, key=lambda r: r["per_100_moves"]) if rows else None


def generate_plan(layer0: dict | None, engine: dict | None,
                  today: date | None = None) -> dict:
    today = today or date.today()
    plan: dict = {
        "created": today.isoformat(),
        "retest_date": (today + timedelta(weeks=4)).isoformat(),
        "framing": ("Thinking-system first: one habit and one check at a "
                    "time, trained on your own positions — not "
                    "memorization."),
        "primary_focus": None,
        "secondary_focus": None,
        "drill_quotas": [],
        "opening_repairs": [],
        "session_rules": [],
        "pre_move_checklist": [],
        "targets": [],
        "missing_data_steps": [],
    }
    if not layer0 and not engine:
        plan["missing_data_steps"].append(
            "No analysis yet — run `blunder-atlas space --username "
            "<you>` first, then the engine command with --motifs.")
        plan["primary_focus"] = {
            "title": "Get a diagnosis",
            "evidence": "no snapshots stored yet",
            "action": "Import your games and run Layer-0 + engine/motifs.",
        }
        return plan
    if layer0 and not engine:
        plan["missing_data_steps"].append(
            "No engine/motif snapshot yet — run `blunder-atlas engine "
            "--motifs` on a recent subset so the plan can name tactic "
            "leaks, not just patterns.")
    if engine and not layer0:
        plan["missing_data_steps"].append(
            "No Layer-0 snapshot yet — run `blunder-atlas space` so the "
            "plan can use daypart/opening/session patterns.")

    moves_n = (engine or {}).get("player_moves")
    allowed = _top_motif(engine, "allowed")
    missed = _top_motif(engine, "missed")
    phases = {r["label"]: r for r in _rows(engine, "by_phase")}
    overall_e = (_rows(engine, "overall") or [None])[0]

    # --- primary focus: top allowed motif, else phase leak, else L0 --
    if allowed:
        label = MOTIF_LABELS.get(allowed["motif"], allowed["motif"])
        plan["primary_focus"] = {
            "title": f"Stop allowing {label}",
            "evidence": (f"{allowed['tagged']} tagged in {moves_n} moves "
                         f"({allowed['per_100_moves']:.2f} per 100 moves) "
                         f"— your most-allowed tactic"),
            "action": ("Run the pre-move check every move in training "
                       "games; drills below are weighted to this motif."),
        }
        plan["targets"].append({
            "metric": f"allowed_{allowed['motif']}_per_100",
            "from": allowed["per_100_moves"],
            "to": round(allowed["per_100_moves"] * 0.75, 2),
            "unit": "per 100 moves",
            "evidence": "25% reduction by re-test",
        })
    elif phases and overall_e:
        worst = max(phases.values(), key=lambda r: r["blunders_per_100"])
        plan["primary_focus"] = {
            "title": f"{worst['label'].capitalize()} move quality",
            "evidence": (f"{worst['blunders_per_100']:.1f} blunders/100 "
                         f"moves in the {worst['label']} "
                         f"(n={worst['moves']} moves) vs "
                         f"{overall_e['blunders_per_100']:.1f} overall"),
            "action": "Slow down in that phase; candidate-move check.",
        }
    else:
        plan["primary_focus"] = {
            "title": "Build the engine diagnosis",
            "evidence": "Layer-0 patterns only so far",
            "action": "Run engine + motifs on a recent subset.",
        }

    # --- secondary: conversion leak, else missed motif, else phase ---
    conversion = (engine or {}).get("conversion") or {}
    save = (engine or {}).get("save") or {}
    if conversion.get("games", 0) >= 30 and \
            conversion.get("score_pct", 100) < 70:
        plan["secondary_focus"] = {
            "title": "Convert winning positions",
            "evidence": (f"reached ≥ +2.00 in {conversion['games']} games, "
                         f"scored {conversion['score_pct']:.1f}%"
                         + (f"; save rate {save['score_pct']:.1f}% from "
                            f"≤ −2.00 (n={save['games']}) — you fight back "
                            f"better than you close out"
                            if save.get("games") else "")),
            "action": ("When clearly better: trade pieces not pawns, "
                       "kill counterplay first, then push. No relaxing "
                       "on the pre-move check."),
        }
        plan["targets"].append({
            "metric": "conversion_pct",
            "from": conversion["score_pct"],
            "to": min(75.0, round(conversion["score_pct"] + 5, 1)),
            "unit": "%",
            "evidence": f"+5pp from n={conversion['games']} games",
        })
    elif missed:
        label = MOTIF_LABELS.get(missed["motif"], missed["motif"])
        plan["secondary_focus"] = {
            "title": f"Spot {label} for yourself",
            "evidence": (f"{missed['tagged']} missed in {moves_n} moves "
                         f"({missed['per_100_moves']:.2f} per 100 moves)"),
            "action": "Checks, captures, threats scan before quiet moves.",
        }
    elif phases and overall_e:
        worst = max(phases.values(), key=lambda r: r["blunders_per_100"])
        if worst["blunders_per_100"] > 1.5 * overall_e["blunders_per_100"]:
            plan["secondary_focus"] = {
                "title": f"{worst['label'].capitalize()} is the leak phase",
                "evidence": (f"ACPL {worst['acpl']:.1f}, "
                             f"{worst['blunders_per_100']:.1f} blunders/100 "
                             f"(n={worst['moves']} moves)"),
                "action": "Budget clock for that phase; don't blitz it.",
            }

    # --- drill quotas -------------------------------------------------
    if allowed:
        plan["drill_quotas"].append({
            "drills_per_week": 40,
            "focus": f"allowed {MOTIF_LABELS.get(allowed['motif'], allowed['motif'])}",
            "evidence": (f"{allowed['per_100_moves']:.2f} per 100 moves; "
                         "5 sessions × 8 drills, spaced repetition on"),
        })
    if missed:
        plan["drill_quotas"].append({
            "drills_per_week": 20,
            "focus": f"missed {MOTIF_LABELS.get(missed['motif'], missed['motif'])}",
            "evidence": f"{missed['per_100_moves']:.2f} per 100 moves",
        })
    if not plan["drill_quotas"]:
        plan["drill_quotas"].append({
            "drills_per_week": 20,
            "focus": "mixed motif drills once engine data exists",
            "evidence": "no motif snapshot yet",
        })

    # --- opening repairs (Layer-0, n>=30, clearly leaking) -----------
    openings = [r for r in _rows(layer0, "by_opening") if r["n"] >= 30]
    leaking = sorted(
        [r for r in openings
         if r["score_pct"] < 48 or (r.get("residual_pp") is not None
                                    and r["residual_pp"] < -3)],
        key=lambda r: (r.get("residual_pp")
                       if r.get("residual_pp") is not None
                       else r["score_pct"] - 50))
    for r in leaking[:3]:
        plan["opening_repairs"].append({
            "opening": r["label"],
            "evidence": (f"{r['score_pct']:.1f}% over n={r['n']} games"
                         + (f", {r['residual_pp']:+.1f}pp vs Elo expectation"
                            if r.get("residual_pp") is not None else "")),
            "action": ("Review your last 5 losses in this line; find the "
                       "first position you didn't understand, repair that "
                       "one idea — not a memorized tree."),
        })

    # --- session rules ------------------------------------------------
    dayparts = [r for r in _rows(layer0, "by_daypart_vs_expected")
                if r["n"] >= 100 and r.get("residual_pp") is not None]
    if dayparts:
        worst = min(dayparts, key=lambda r: r["residual_pp"])
        best = max(dayparts, key=lambda r: r["residual_pp"])
        if worst["residual_pp"] <= -1:
            plan["session_rules"].append({
                "rule": (f"Hard stop / no rated games in the "
                         f"{worst['label']} window"),
                "evidence": (f"{worst['residual_pp']:+.1f}pp vs Elo "
                             f"expectation, n={worst['n']} games "
                             f"(best window {best['label']} "
                             f"{best['residual_pp']:+.1f}pp, n={best['n']})"),
            })
    after = {r["label"]: r for r in _rows(layer0, "after_previous")}
    overall_l0 = (_rows(layer0, "overall") or [None])[0]
    if overall_l0 and "after a L" in after and after["after a L"]["n"] >= 100:
        drop = after["after a L"]["score_pct"] - overall_l0["score_pct"]
        if drop <= -3:
            plan["session_rules"].append({
                "rule": "Two-loss stop rule: two straight losses ends "
                        "rated play for the session",
                "evidence": (f"score after a loss "
                             f"{after['after a L']['score_pct']:.1f}% "
                             f"(n={after['after a L']['n']}) vs "
                             f"{overall_l0['score_pct']:.1f}% overall"),
            })
        else:
            plan["session_rules"].append({
                "rule": "Keep a session cap anyway; tilt is not your "
                        "measured problem",
                "evidence": (f"score after a loss "
                             f"{after['after a L']['score_pct']:.1f}% "
                             f"(n={after['after a L']['n']}) vs "
                             f"{overall_l0['score_pct']:.1f}% overall — "
                             "no measurable tilt"),
            })

    # --- checklist from top motifs ------------------------------------
    checklist = []
    allowed_rows = [r for r in ((engine or {}).get("motifs") or {})
                    .get("allowed") or [] if r["motif"] != "other"]
    allowed_rows.sort(key=lambda r: -r["per_100_moves"])
    for row in allowed_rows[:2] + ([missed] if missed else []):
        if row and row["motif"] in _CHECKLIST:
            item = _CHECKLIST[row["motif"]]
            if item not in checklist:
                checklist.append(item)
    checklist.append("Candidate moves: name 2–3, then check the "
                     "opponent's best reply to each.")
    plan["pre_move_checklist"] = checklist

    if overall_e:
        plan["targets"].append({
            "metric": "blunders_per_100",
            "from": overall_e["blunders_per_100"],
            "to": round(overall_e["blunders_per_100"] * 0.85, 2),
            "unit": "per 100 moves",
            "evidence": (f"15% reduction from ACPL {overall_e['acpl']:.1f} "
                         f"baseline (n={overall_e['moves']} moves)"),
        })
    return plan
