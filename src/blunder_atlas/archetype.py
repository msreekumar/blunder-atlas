"""Warrior archetype: how a player fights, from verified signals.

The identity layer above the coach and the piece-personality fun
stats. Five axes (Aggression, Resilience, Precision, Patience,
Chaos) are scored 0-100 from deterministic, documented component
rules over Layer-0 game patterns + fun stats. Locally, an engine
snapshot can enrich Resilience (save rate) and Precision
(conversion) — labelled as engine-enriched when it does. The hosted
demo mirrors the Layer-0 + fun-stats rules in JavaScript
(``docs/app.js``); parity is tested on shared fixtures.

Honesty rules, same as everywhere else in Blunder Atlas:

- Every axis cites the numbers behind it, with sample sizes.
- Components with too little evidence are dropped and the remaining
  weights renormalised — never guessed.
- Under 30 games the archetype is "still forming"; 30-99 is
  provisional; 100+ is established.
- Archetype names are identity-positive. There is no insult label
  and no ranking of worth: a Fortress is not worse than an Attacker,
  it is a different way to fight.
"""
from __future__ import annotations

import html
import math
from collections import Counter
from urllib.parse import quote

from .funstats import PIECE_GLYPHS
from .models import is_placeholder_opening
from .metrics import analyze, daypart
from .models import Game

SITE_URL = "https://msreekumar.github.io/blunder-atlas/"
MIN_GAMES_FORMING = 30
MIN_GAMES_ESTABLISHED = 100

AXIS_LABELS = {
    "aggression": "Aggression",
    "resilience": "Resilience",
    "precision": "Precision",
    "patience": "Patience",
    "chaos": "Chaos",
}

ARCHETYPES = {
    "relentless_attacker": {
        "title": "The Relentless Attacker", "glyph": "⚔️",
        "tagline": "You don't wait for the position to come to you — "
                   "you go and take it.",
    },
    "fortress": {
        "title": "The Fortress", "glyph": "🏰",
        "tagline": "Hard to break, patient under pressure, and still "
                   "standing when the dust settles.",
    },
    "surgeon": {
        "title": "The Surgeon", "glyph": "🎯",
        "tagline": "Precise, economical, and ruthless about turning "
                   "small edges into full points.",
    },
    "comeback_artist": {
        "title": "The Comeback Artist", "glyph": "🔥",
        "tagline": "You make opponents earn every point — losing "
                   "positions are where you get dangerous.",
    },
    "night_owl_warrior": {
        "title": "The Night-Owl Warrior", "glyph": "🦉",
        "tagline": "Your battles happen after dark, and you keep "
                   "showing up for them.",
    },
    "endgame_grinder": {
        "title": "The Endgame Grinder", "glyph": "♟️",
        "tagline": "Long games are your home turf — you squeeze "
                   "until something gives.",
    },
    "chaos_merchant": {
        "title": "The Chaos Merchant", "glyph": "🌀",
        "tagline": "Varied openings, early adventures, positions "
                   "nobody has a script for — including you, and "
                   "that's the point.",
    },
    "complete_warrior": {
        "title": "The Complete Warrior", "glyph": "🛡️",
        "tagline": "No single weapon defines you — you fight the "
                   "position in front of you.",
    },
    "warrior_in_formation": {
        "title": "The Warrior in Formation", "glyph": "🌱",
        "tagline": "Your fighting style is still forming — a few "
                   "more battles and it will name itself.",
    },
}


def _r1(value):
    return None if value is None else round(float(value), 1)


def _pct(n, d):
    return _r1(100 * n / d) if d else None


def _fmt(n) -> str:
    return f"{int(n):,}"


def _scale(value, low, high):
    """Linear 0-100 between anchors, clamped. low>high inverts."""
    if value is None:
        return None
    if high == low:
        return 50.0
    score = 100 * (value - low) / (high - low)
    return max(0.0, min(100.0, score))


# ---------------------------------------------------------------------
# Signals: one flat, JSON-friendly dict both implementations produce.
# ---------------------------------------------------------------------

def _fun_signals(fun_stats: dict | None) -> dict:
    fun = fun_stats or {}
    queen = fun.get("queen") or {}
    first = fun.get("first_capture") or {}
    king = fun.get("king") or {}
    parsed = fun.get("games_parsed") or 0
    return {
        "fun_games": parsed,
        "queen_out_by_10_pct": queen.get("out_by_move_10_pct"),
        "queen_avg_first_move": queen.get("avg_first_move"),
        "queen_survival_pct": queen.get("survival_pct"),
        "first_capture_avg_move": first.get("avg_move"),
        "first_capture_player_pct": first.get("player_first_pct"),
        "first_capture_games": first.get("games") or 0,
        "promotions": fun.get("promotions") or 0,
        "promotions_per_100": _pct(fun.get("promotions") or 0, parsed),
        "king_avg_moves_in_wins": king.get("avg_moves_in_wins"),
    }


def _engine_signals(engine: dict | None) -> dict:
    engine = engine or {}
    conv = engine.get("conversion") or {}
    save = engine.get("save") or {}
    return {
        "conversion_pct": conv.get("score_pct"),
        "conversion_games": conv.get("games") or 0,
        "save_pct": save.get("score_pct"),
        "save_games": save.get("games") or 0,
        "engine_enriched": bool(conv.get("games") or save.get("games")),
    }


def _summary_signals(summary: dict | None) -> dict:
    summary = summary or {}
    sections = summary.get("sections") or {}
    overall = (sections.get("overall") or [{}])[0]
    games = overall.get("n") or summary.get("games") or 0
    wins = overall.get("wins") or 0
    draws = overall.get("draws") or 0
    losses = overall.get("losses") or 0
    term = {r.get("label"): r for r in sections.get("by_termination") or []}
    mate = term.get("checkmated") or {}
    resigned = term.get("resigned") or {}
    after_loss = next(
        (r for r in sections.get("after_previous") or []
         if r.get("label") == "after a L"), None)
    dayparts = sections.get("by_daypart_vs_expected") or []
    timed = sum(r.get("n") or 0 for r in dayparts)
    night = sum(r.get("n") or 0 for r in dayparts
                if r.get("label") in ("23:00-02:00", "02:00-06:00"))
    best = None
    for row in dayparts:
        if (row.get("n") or 0) >= 100 and row.get("residual_pp") is not None:
            if best is None or row["residual_pp"] > best["residual_pp"]:
                best = row
    return {
        "games": games, "wins": wins, "draws": draws, "losses": losses,
        "score_pct": overall.get("score_pct"),
        "residual_pp": overall.get("residual_pp"),
        "accuracy": summary.get("mean_player_accuracy"),
        "accuracy_games": summary.get("accuracy_games") or 0,
        "mate_wins": mate.get("wins") or 0,
        "mate_win_share": _pct(mate.get("wins") or 0, wins),
        "mate_losses": mate.get("losses") or 0,
        "mate_loss_share": _pct(mate.get("losses") or 0, losses),
        "resign_losses": resigned.get("losses") or 0,
        "resign_loss_share": _pct(resigned.get("losses") or 0, losses),
        "draw_rate": _pct(draws, games),
        "after_loss_score": after_loss.get("score_pct") if after_loss else None,
        "after_loss_games": after_loss.get("n") if after_loss else 0,
        "after_loss_delta": (
            _r1(after_loss["score_pct"] - overall["score_pct"])
            if after_loss and overall.get("score_pct") is not None
            else None),
        "night_games": night, "timed_games": timed,
        "night_share": _pct(night, timed),
        "best_daypart": best.get("label") if best else None,
        "best_daypart_residual": best.get("residual_pp") if best else None,
        "best_daypart_games": best.get("n") if best else 0,
    }


def signals_from_summary(summary: dict | None,
                         fun_stats: dict | None = None,
                         engine: dict | None = None) -> dict:
    """Archetype signals from a Layer-0 summary alone (restore path).

    Move-length and opening-variety signals need the raw games, so
    they stay None here and their axis components drop out honestly.
    """
    signals = _summary_signals(summary)
    signals.update({
        "avg_moves": None, "move_games": 0,
        "short_wins": 0, "short_win_share": None,
        "long_games": 0, "long_game_share": None,
        "distinct_openings": None, "named_opening_games": 0,
        "top_opening_share": None, "effective_openings": None,
        "gambit_games": 0, "gambit_share": None,
    })
    signals.update(_fun_signals(fun_stats))
    signals.update(_engine_signals(engine))
    return signals


def signals_from_games(games: list[Game],
                       summary: dict | None = None,
                       fun_stats: dict | None = None,
                       engine: dict | None = None,
                       tz_name: str = "America/Los_Angeles") -> dict:
    """Full signals from raw games (+ summary/fun/engine when present)."""
    if summary is None:
        summary = analyze(games, tz_name=tz_name)
    signals = signals_from_summary(summary, fun_stats, engine)
    wins = [g for g in games if g.result == "W"]
    move_counts = [g.move_count for g in games if g.move_count]
    win_moves = [g.move_count for g in wins if g.move_count]
    short_wins = sum(1 for m in win_moves if m <= 25)
    long_games = sum(1 for m in move_counts if m >= 40)
    openings = Counter(g.opening for g in games
                       if g.opening
                       and not is_placeholder_opening(g.opening))
    named = sum(openings.values())
    effective = None
    if named:
        herfindahl = sum((n / named) ** 2 for n in openings.values())
        effective = _r1(1 / herfindahl) if herfindahl else None
    gambit_games = sum(n for name, n in openings.items()
                       if "gambit" in name.lower())
    signals.update({
        "avg_moves": _r1(sum(move_counts) / len(move_counts))
        if move_counts else None,
        "move_games": len(move_counts),
        "short_wins": short_wins,
        "short_win_share": _pct(short_wins, len(win_moves)),
        "long_games": long_games,
        "long_game_share": _pct(long_games, len(move_counts)),
        "distinct_openings": len(openings) if named else None,
        "named_opening_games": named,
        "top_opening_share": _pct(max(openings.values()), named)
        if named else None,
        "effective_openings": effective,
        "gambit_games": gambit_games,
        "gambit_share": _pct(gambit_games, named),
    })
    # If the summary carried no timed games (e.g. PGN-only), derive
    # the night share from end times directly.
    if not signals["timed_games"]:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo(tz_name)
        timed = [g for g in games if g.end_time]
        night = sum(1 for g in timed
                    if daypart(g.end_time.astimezone(tz).hour)
                    in ("23:00-02:00", "02:00-06:00"))
        signals["timed_games"] = len(timed)
        signals["night_games"] = night
        signals["night_share"] = _pct(night, len(timed))
    return signals


# ---------------------------------------------------------------------
# Axes
# ---------------------------------------------------------------------

def _component(cid, label, value, low, high, weight, display, gate=True):
    if value is None or not gate:
        return None
    return {"id": cid, "label": label, "value": value,
            "score": round(_scale(value, low, high)),
            "weight": weight, "display": display}


def _axis(axis_id, components):
    live = [c for c in components if c]
    if not live:
        return {"id": axis_id, "label": AXIS_LABELS[axis_id],
                "score": None, "components": [], "evidence": []}
    total_weight = sum(c["weight"] for c in live)
    score = round(sum(c["score"] * c["weight"] for c in live)
                  / total_weight)
    return {"id": axis_id, "label": AXIS_LABELS[axis_id],
            "score": score, "components": live,
            "evidence": [c["display"] for c in live]}


def compute_axes(signals: dict) -> dict:
    s = signals
    games = s.get("games") or 0
    wins, losses = s.get("wins") or 0, s.get("losses") or 0
    fun_ok = (s.get("fun_games") or 0) >= MIN_GAMES_FORMING
    axes = {}
    axes["aggression"] = _axis("aggression", [
        _component("mate_wins", "Wins by checkmate", s.get("mate_win_share"),
                   5, 45, 30,
                   f"{s.get('mate_win_share')}% of wins end in checkmate "
                   f"({_fmt(s.get('mate_wins') or 0)} of {_fmt(wins)} wins)",
                   gate=wins >= 20),
        _component("queen_early", "Queen out early",
                   s.get("queen_out_by_10_pct"), 5, 70, 20,
                   f"queen out by move 10 in "
                   f"{s.get('queen_out_by_10_pct')}% of games "
                   f"(based on {_fmt(s.get('fun_games') or 0)} games)",
                   gate=fun_ok),
        _component("short_wins", "Short wins", s.get("short_win_share"),
                   5, 50, 25,
                   f"{s.get('short_win_share')}% of wins finish by "
                   f"move 25 ({_fmt(s.get('short_wins') or 0)} wins)",
                   gate=wins >= 20 and (s.get("move_games") or 0) >= 30),
        _component("first_capture", "First capture",
                   s.get("first_capture_player_pct"), 35, 65, 15,
                   f"you make the first capture "
                   f"{s.get('first_capture_player_pct')}% of the time "
                   f"(based on {_fmt(s.get('first_capture_games') or 0)} "
                   f"games)",
                   gate=fun_ok
                   and (s.get("first_capture_games") or 0) >= 30),
        _component("early_contact", "Early contact",
                   s.get("first_capture_avg_move"), 10, 4, 10,
                   f"first capture lands around move "
                   f"{s.get('first_capture_avg_move')} on average",
                   gate=fun_ok
                   and (s.get("first_capture_games") or 0) >= 30),
    ])
    non_resign = (None if s.get("resign_loss_share") is None
                  else _r1(100 - s["resign_loss_share"]))
    axes["resilience"] = _axis("resilience", [
        _component("never_resign", "Fights to the end", non_resign,
                   50, 95, 30,
                   f"only {s.get('resign_loss_share')}% of losses end "
                   f"in resignation ({_fmt(s.get('resign_losses') or 0)} "
                   f"of {_fmt(losses)} losses) — opponents have to "
                   f"finish the job",
                   gate=losses >= 20),
        _component("mate_losses", "Games go the distance",
                   s.get("mate_loss_share"), 20, 75, 20,
                   f"{s.get('mate_loss_share')}% of losses end in "
                   f"checkmate ({_fmt(s.get('mate_losses') or 0)} of "
                   f"{_fmt(losses)}) — you stay in the fight",
                   gate=losses >= 20),
        _component("after_loss", "Steadiness after a loss",
                   s.get("after_loss_delta"), -10, 5, 25,
                   f"after a loss you score {s.get('after_loss_score')} "
                   f"points per 100 games vs {s.get('score_pct')} "
                   f"overall (based on "
                   f"{_fmt(s.get('after_loss_games') or 0)} games)",
                   gate=(s.get("after_loss_games") or 0) >= 30),
        _component("save_rate", "Engine save rate", s.get("save_pct"),
                   10, 50, 25,
                   f"engine-checked: {s.get('save_pct')} points per 100 "
                   f"clearly-losing games (based on "
                   f"{_fmt(s.get('save_games') or 0)} games)",
                   gate=(s.get("save_games") or 0) >= 30),
    ])
    axes["precision"] = _axis("precision", [
        _component("accuracy", "Move accuracy", s.get("accuracy"),
                   55, 92, 45,
                   f"average accuracy {s.get('accuracy')} (based on "
                   f"{_fmt(s.get('accuracy_games') or 0)} games "
                   f"reporting it)",
                   gate=(s.get("accuracy_games") or 0) >= 30),
        _component("vs_expected", "Outscoring your rating",
                   s.get("residual_pp"), -5, 5, 30,
                   f"{s.get('residual_pp'):+} points per 100 games vs "
                   f"what the ratings predicted (based on "
                   f"{_fmt(games)} games)"
                   if s.get("residual_pp") is not None else "",
                   gate=games >= 30),
        _component("conversion", "Engine conversion",
                   s.get("conversion_pct"), 40, 85, 25,
                   f"engine-checked: {s.get('conversion_pct')} points "
                   f"per 100 clearly-winning games (based on "
                   f"{_fmt(s.get('conversion_games') or 0)} games)",
                   gate=(s.get("conversion_games") or 0) >= 30),
    ])
    axes["patience"] = _axis("patience", [
        _component("avg_moves", "Game length", s.get("avg_moves"),
                   25, 55, 30,
                   f"games last {s.get('avg_moves')} moves on average "
                   f"(based on {_fmt(s.get('move_games') or 0)} games)",
                   gate=(s.get("move_games") or 0) >= 30),
        _component("long_games", "Long games", s.get("long_game_share"),
                   10, 70, 25,
                   f"{s.get('long_game_share')}% of games reach move 40 "
                   f"({_fmt(s.get('long_games') or 0)} games)",
                   gate=(s.get("move_games") or 0) >= 30),
        _component("draws", "Draws held", s.get("draw_rate"),
                   0, 20, 20,
                   f"{s.get('draw_rate')}% of games are draws "
                   f"({_fmt(s.get('draws') or 0)} of {_fmt(games)})",
                   gate=games >= 30),
        _component("queen_late", "Queen waits her moment",
                   s.get("queen_avg_first_move"), 6, 18, 15,
                   f"queen first moves around move "
                   f"{s.get('queen_avg_first_move')} on average",
                   gate=fun_ok),
        _component("queen_survival", "Queen survives",
                   s.get("queen_survival_pct"), 20, 80, 10,
                   f"original queen still standing at the end in "
                   f"{s.get('queen_survival_pct')}% of games",
                   gate=fun_ok),
    ])
    effective = s.get("effective_openings")
    variety = (None if not effective
               else _r1(100 * math.log(max(effective, 1) / 3)
                        / math.log(40 / 3)))
    variety = None if variety is None else max(0.0, min(100.0, variety))
    queen_gone = (None if s.get("queen_survival_pct") is None
                  else _r1(100 - s["queen_survival_pct"]))
    axes["chaos"] = _axis("chaos", [
        _component("opening_variety", "Opening variety", variety,
                   0, 100, 30,
                   f"{_fmt(s.get('distinct_openings') or 0)} different "
                   f"openings across "
                   f"{_fmt(s.get('named_opening_games') or 0)} games "
                   f"(about {effective} effective openings; your most "
                   f"played is {s.get('top_opening_share')}% of games)",
                   gate=(s.get("named_opening_games") or 0) >= 30),
        _component("gambits", "Gambit appetite", s.get("gambit_share"),
                   0, 25, 20,
                   f"{s.get('gambit_share')}% of named-opening games "
                   f"are gambits ({_fmt(s.get('gambit_games') or 0)} "
                   f"games)",
                   gate=(s.get("named_opening_games") or 0) >= 30),
        _component("queen_adventures", "Queen adventures",
                   s.get("queen_out_by_10_pct"), 5, 70, 20,
                   f"queen out by move 10 in "
                   f"{s.get('queen_out_by_10_pct')}% of games",
                   gate=fun_ok),
        _component("queen_risk", "Queen lives dangerously", queen_gone,
                   20, 80, 15,
                   f"queen is gone by the end in {queen_gone}% of games",
                   gate=fun_ok),
        _component("promotions", "Pawn heroes",
                   s.get("promotions_per_100"), 0, 15, 15,
                   f"{_fmt(s.get('promotions') or 0)} promotions "
                   f"({s.get('promotions_per_100')} per 100 games)",
                   gate=fun_ok),
    ])
    return axes


# ---------------------------------------------------------------------
# Archetype selection
# ---------------------------------------------------------------------

def _description(archetype_id: str, s: dict, axes: dict) -> str:
    games = _fmt(s.get("games") or 0)
    if archetype_id == "relentless_attacker":
        return (f"{s.get('mate_win_share')}% of your wins end in "
                f"checkmate and your queen is out by move 10 in "
                f"{s.get('queen_out_by_10_pct')}% of games, based on "
                f"{games} games — you create the problems.")
    if archetype_id == "fortress":
        return (f"Games against you last {s.get('avg_moves')} moves "
                f"on average and {s.get('long_game_share')}% reach "
                f"move 40, based on {games} games — breaking you "
                f"takes work.")
    if archetype_id == "surgeon":
        bits = []
        if s.get("accuracy") is not None:
            bits.append(f"average accuracy {s['accuracy']} over "
                        f"{_fmt(s.get('accuracy_games') or 0)} games")
        if s.get("conversion_pct") is not None:
            bits.append(f"{s['conversion_pct']} points per 100 "
                        f"clearly-winning games (engine-checked)")
        return ("Precision is the signature: " + "; ".join(bits) +
                f", based on {games} games.")
    if archetype_id == "comeback_artist":
        bits = [f"only {s.get('resign_loss_share')}% of your losses "
                f"end in resignation"]
        if s.get("save_pct") is not None:
            bits.append(f"you still score {s['save_pct']} points "
                        f"per 100 clearly-losing games "
                        f"(engine-checked, based on "
                        f"{_fmt(s.get('save_games') or 0)} games)")
        elif s.get("after_loss_score") is not None:
            bits.append(f"after a loss you score "
                        f"{s['after_loss_score']} points per 100 "
                        f"games")
        return "; ".join(bits) + f", based on {games} games."
    if archetype_id == "night_owl_warrior":
        return (f"{s.get('night_share')}% of your timed games end "
                f"between 11pm and 6am "
                f"({_fmt(s.get('night_games') or 0)} of "
                f"{_fmt(s.get('timed_games') or 0)}), and your "
                f"resilience scores "
                f"{axes['resilience']['score']} — the night shift "
                f"suits your fight.")
    if archetype_id == "endgame_grinder":
        return (f"{s.get('long_game_share')}% of your games reach "
                f"move 40 and {_fmt(s.get('promotions') or 0)} of "
                f"your pawns promoted, based on {games} games — you "
                f"win the long argument.")
    if archetype_id == "chaos_merchant":
        return (f"{_fmt(s.get('distinct_openings') or 0)} different "
                f"openings and gambits in {s.get('gambit_share')}% "
                f"of named-opening games, based on {games} games — "
                f"predictable is not on the menu.")
    if archetype_id == "warrior_in_formation":
        return (f"Based on {games} games so far. Around "
                f"{MIN_GAMES_FORMING} games a provisional archetype "
                f"appears; {MIN_GAMES_ESTABLISHED}+ makes it "
                f"established.")
    ranked = sorted((a for a in axes.values() if a["score"] is not None),
                    key=lambda a: -a["score"])
    top = " and ".join(f"{a['label']} {a['score']}" for a in ranked[:2])
    return (f"Your strongest axes are {top}, based on {games} games "
            f"— balanced, adaptable, hard to prepare for.")


def compute_archetype(signals: dict) -> dict:
    """Deterministic archetype from signals (see module docstring)."""
    s = signals
    axes = compute_axes(s)
    score = {k: (v["score"] if v["score"] is not None else 0)
             for k, v in axes.items()}
    games = s.get("games") or 0
    confidence = ("forming" if games < MIN_GAMES_FORMING else
                  "provisional" if games < MIN_GAMES_ESTABLISHED
                  else "established")
    long_component = next(
        (c["score"] for c in axes["patience"]["components"]
         if c["id"] == "long_games"), score["patience"])
    candidates = []  # (strength, id)
    if score["aggression"] >= 58:
        candidates.append((float(score["aggression"]),
                           "relentless_attacker"))
    if score["patience"] >= 55 and \
            0.55 * score["patience"] + 0.45 * score["resilience"] >= 60:
        candidates.append((round(0.55 * score["patience"]
                                 + 0.45 * score["resilience"], 1),
                           "fortress"))
    if score["precision"] >= 70:
        candidates.append((float(score["precision"]), "surgeon"))
    if score["resilience"] >= 65:
        candidates.append((float(score["resilience"]),
                           "comeback_artist"))
    if (s.get("night_share") or 0) >= 55 \
            and (s.get("timed_games") or 0) >= 30:
        candidates.append((round(0.85 * s["night_share"]
                                 + 0.15 * score["resilience"], 1),
                           "night_owl_warrior"))
    if 0.6 * score["patience"] + 0.4 * long_component >= 58 \
            and (s.get("long_game_share") or 0) >= 40 \
            and (s.get("promotions_per_100") or 0) >= 6.5:
        candidates.append((round(0.6 * score["patience"]
                                 + 0.4 * long_component, 1),
                           "endgame_grinder"))
    if score["chaos"] >= 68:
        candidates.append((float(score["chaos"]), "chaos_merchant"))
    # Deterministic: strength desc, then fixed archetype order.
    order = list(ARCHETYPES)
    candidates.sort(key=lambda c: (-c[0], order.index(c[1])))

    if confidence == "forming":
        primary_id = "warrior_in_formation"
        secondary = None
    elif candidates:
        primary_id = candidates[0][1]
        secondary = next(
            ({"id": cid, **ARCHETYPES[cid], "strength": strength,
              "description": _description(cid, s, axes)}
             for strength, cid in candidates[1:] if strength >= 58),
            None)
    else:
        primary_id = "complete_warrior"
        secondary = None
    primary = {"id": primary_id, **ARCHETYPES[primary_id],
               "strength": candidates[0][0] if candidates
               and confidence != "forming" else None,
               "description": _description(primary_id, s, axes)}
    return {
        "primary": primary,
        "secondary": secondary,
        "axes": axes,
        "signals": s,
        "games": games,
        "confidence": confidence,
        "engine_enriched": bool(s.get("engine_enriched")),
        "basis": ("Layer-0 patterns + piece personality"
                  + (" + engine conversion/save (local snapshot)"
                     if s.get("engine_enriched") else "")),
    }


def archetype_for_games(games: list[Game], summary=None, fun_stats=None,
                        engine=None,
                        tz_name: str = "America/Los_Angeles") -> dict:
    return compute_archetype(signals_from_games(
        games, summary, fun_stats, engine, tz_name))


def archetype_for_summary(summary, fun_stats=None, engine=None) -> dict:
    return compute_archetype(
        signals_from_summary(summary, fun_stats, engine))


# ---------------------------------------------------------------------
# Share text + space rendering
# ---------------------------------------------------------------------

def _card_glyph(card: dict) -> str:
    for name, glyph in PIECE_GLYPHS.items():
        if name in card.get("headline", ""):
            return glyph
    return "♟"


def share_text(archetype: dict, fun_stats: dict | None = None,
               username: str | None = None) -> str:
    primary = archetype["primary"]
    secondary = archetype.get("secondary")
    title = primary["title"]
    if secondary:
        title += f" (with a streak of {secondary['title']})"
    lines = [f"{primary['glyph']} I'm {title} — based on "
             f"{_fmt(archetype.get('games') or 0)} games."]
    axes = archetype.get("axes") or {}
    axis_bits = [f"{axes[k]['label']} {axes[k]['score']}"
                 for k in AXIS_LABELS
                 if axes.get(k, {}).get("score") is not None]
    if axis_bits:
        lines.append("⚔️ " + " · ".join(axis_bits))
    cards = (fun_stats or {}).get("cards") or []
    lines += [f"{_card_glyph(c)} {c['headline']}" for c in cards[:3]]
    link = SITE_URL + (f"?vs={quote(username)}" if username else "")
    lines.append(f"Compare yours — what's your warrior personality? "
                 f"{link}")
    lines.append("Blunder Atlas — your personal chess coach, "
                 "trained on your own games.")
    return "\n".join(lines)


def render_archetype_html(archetype: dict | None,
                          fun_stats: dict | None = None,
                          username: str | None = None) -> str:
    if not archetype or not archetype.get("primary"):
        return ""
    esc = html.escape
    primary = archetype["primary"]
    secondary = archetype.get("secondary")
    bars = []
    for axis_id in AXIS_LABELS:
        axis = (archetype.get("axes") or {}).get(axis_id) or {}
        if axis.get("score") is None:
            continue
        evidence = "; ".join(axis.get("evidence") or [])
        bars.append(
            f"<div class='axis-row'><span class='axis-label'>"
            f"{esc(axis['label'])}</span>"
            f"<span class='bar axis-bar'><i style='width:"
            f"{axis['score']}%'></i></span>"
            f"<b>{axis['score']}</b></div>"
            + (f"<p class='note axis-evidence'>{esc(evidence)}.</p>"
               if evidence else ""))
    streak = (f"<p class='note'>with a streak of "
              f"<b>{esc(secondary['title'])}</b> — "
              f"{esc(secondary['description'])}</p>"
              if secondary else "")
    confidence = archetype.get("confidence")
    conf_note = {
        "forming": "Still forming — more games will sharpen this.",
        "provisional": "Provisional — based on under 100 games.",
        "established": "",
    }.get(confidence, "")
    return (
        "<div class='card archetype'><h2>⚔️ Your warrior personality</h2>"
        f"<p class='archetype-title'>{esc(primary['glyph'])} "
        f"{esc(primary['title'])}</p>"
        f"<p>{esc(primary['tagline'])}</p>"
        f"<p class='meaning'>{esc(primary['description'])}</p>"
        f"{streak}{''.join(bars)}"
        f"<p class='note'>Basis: {esc(archetype.get('basis', ''))}. "
        f"Axes are 0–100 fighting-style measures, not a ranking of "
        f"worth. {esc(conf_note)}</p>"
        f"<h3>Share it</h3><pre class='share-text'>"
        f"{esc(share_text(archetype, fun_stats, username))}</pre></div>")
