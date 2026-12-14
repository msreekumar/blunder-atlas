"""Thinking principles, mapped to a player's own diagnosis.

A small library of general chess thinking habits, paraphrased in our
own words and inspired by GM Igor Smirnov's thinking-system approach
(habits and questions over memorization). No course content is
reproduced. Selection is deterministic and rule-based — no LLM — and
every selected principle cites the number that triggered it, with its
sample size. With no engine/motif data, nothing is selected and no
number is invented.

Selection priority (first match is primary; the next two distinct
principles are supporting):

1. Top allowed tactic -> opponent-threat check (king safety instead
   when that tactic is a back-rank / allowed mate).
2. Conversion leak (clearly winning, <70 points per 100, >=30 games)
   -> simplify and restrict counterplay when ahead.
3. Middlegame leak (big slips >=1.5x overall, >=500 moves)
   -> improve your worst piece; prophylaxis rides along as the
   paired habit just below it.
4. Top missed tactic -> candidate moves.
5. King-safety tactics allowed at a real rate, forward pressure
   (only when missed attacking chances cluster and outrun what is
   allowed), and fighting back (a strength) fill supporting slots.
   Candidate moves also pairs with the opponent-threat check when
   there is no missed-tactic data to trigger it directly.
"""
from __future__ import annotations

ATTRIBUTION = (
    "Thinking habits inspired by GM Igor Smirnov's thinking-system "
    "approach, paraphrased in our own words and chosen from your "
    "numbers — not course material."
)

# id, name, thinking question, plain explanation, trigger tags.
# Tags are descriptive (motif/direction/phase/leak/strength), used by
# drills and tests; selection logic below is explicit, not tag-scored.
PRINCIPLES = [
    {
        "id": "opponent_threat_check",
        "name": "Ask what your opponent wants",
        "question": "What does my opponent want to do next — and "
                    "what is en prise after my move?",
        "explanation": "Before settling on a move, look at the "
                       "position from the other side: their checks, "
                       "captures, forks and pins after your move. "
                       "Most allowed tactics are visible one breath "
                       "before they happen.",
        "tags": ["direction:allowed", "motif:hanging_piece",
                 "motif:fork", "motif:pin", "leak:allowed_tactic"],
    },
    {
        "id": "candidate_moves",
        "name": "Name your candidate moves",
        "question": "What are my 2–3 candidate moves — and what is "
                    "the opponent's best reply to each?",
        "explanation": "Don't play the first move that looks fine. "
                       "Name a short list, then test each against "
                       "the reply you'd least like to see. The habit "
                       "finds shots you were missing and filters "
                       "moves that walk into one.",
        "tags": ["direction:missed", "direction:allowed",
                 "leak:missed_tactic"],
    },
    {
        "id": "improve_worst_piece",
        "name": "Improve your worst piece",
        "question": "Which of my pieces is doing the least — and "
                    "where would it be happy?",
        "explanation": "When there is no tactic, the middlegame "
                       "question is simple: find the piece with no "
                       "job and give it one. Quiet improvement beats "
                       "forcing moves that aren't there.",
        "tags": ["phase:middlegame", "leak:middlegame"],
    },
    {
        "id": "prophylaxis",
        "name": "Stop their plan before it starts",
        "question": "What is my opponent planning — and can I make "
                    "it harder before improving my own position?",
        "explanation": "Prophylaxis is one move spent on their idea "
                       "so your next three moves are free. Especially "
                       "in the middlegame, preventing counterplay is "
                       "often stronger than creating your own.",
        "tags": ["phase:middlegame", "leak:middlegame",
                 "direction:allowed"],
    },
    {
        "id": "simplify_when_ahead",
        "name": "When ahead, simplify and squeeze",
        "question": "I'm better — which trade kills their "
                    "counterplay and makes the win boring?",
        "explanation": "A winning position doesn't need brilliance; "
                       "it needs fewer chances for the opponent. "
                       "Trade pieces (not pawns), restrict their "
                       "active pieces, then push. Boring is good.",
        "tags": ["leak:conversion", "phase:endgame"],
    },
    {
        "id": "fight_back",
        "name": "When worse, stay resourceful",
        "question": "I'm worse — what is my most annoying, "
                    "hardest-to-refute try?",
        "explanation": "Losing positions are saved by making the "
                       "opponent solve problems: active pieces, "
                       "tricky threats, no free simplifications for "
                       "them. Keep asking questions until the end.",
        "tags": ["strength:save_rate", "leak:save_rate"],
    },
    {
        "id": "king_safety_first",
        "name": "King safety before adventure",
        "question": "Is my king safe — castled, with luft and a "
                    "covered back rank — before I attack or grab?",
        "explanation": "An exposed king turns every tactic into a "
                       "mate threat. Castle early, mind the back "
                       "rank, and don't open lines toward your own "
                       "king for a pawn.",
        "tags": ["motif:back_rank_mate", "motif:allowed_mate",
                 "direction:allowed", "phase:opening"],
    },
    {
        "id": "forward_pressure",
        "name": "Forward pressure, only when signals cluster",
        "question": "Do several signals point the same way — lead "
                    "in development, their king exposed, a target "
                    "to hit — before I push forward?",
        "explanation": "Moving forward and creating a threat is "
                       "powerful when the position backs it up, and "
                       "just loosening when it doesn't. Attack when "
                       "the signals cluster; improve pieces when "
                       "they don't.",
        "tags": ["direction:missed", "motif:hanging_piece",
                 "motif:fork", "strength:attacking_chances"],
    },
]

_BY_ID = {p["id"]: p for p in PRINCIPLES}

_MOTIF_LABELS = {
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

_KING_MOTIFS = ("back_rank_mate", "allowed_mate")


def principle(principle_id: str) -> dict | None:
    found = _BY_ID.get(principle_id)
    return dict(found) if found else None


def principle_for_drill(motif: str, direction: str) -> dict:
    """The one thinking habit a drill is training."""
    if direction == "allowed" and motif in _KING_MOTIFS:
        chosen = _BY_ID["king_safety_first"]
    elif direction == "allowed":
        chosen = _BY_ID["opponent_threat_check"]
    else:
        chosen = _BY_ID["candidate_moves"]
    return {"id": chosen["id"], "name": chosen["name"],
            "question": chosen["question"]}


def _rows(summary: dict | None, section: str) -> list[dict]:
    if not summary:
        return []
    return (summary.get("sections") or {}).get(section) or []


def _top_motif(engine: dict | None, direction: str) -> dict | None:
    rows = [r for r in ((engine or {}).get("motifs") or {}).get(direction)
            or [] if r.get("motif") not in (None, "other")
            and r.get("tagged")]
    return max(rows, key=lambda r: r["per_100_moves"]) if rows else None


def _selected(principle_id: str, role: str, why: str) -> dict:
    base = _BY_ID[principle_id]
    return {"id": base["id"], "name": base["name"],
            "question": base["question"],
            "explanation": base["explanation"],
            "tags": list(base["tags"]), "role": role, "why": why}


def select_principles(engine: dict | None,
                      layer0: dict | None = None) -> dict:
    """1 primary + up to 2 supporting principles, each citing its
    triggering number. ``layer0`` is accepted for future triggers;
    today's rules need engine/motif data, so without it the result
    is honestly empty rather than generic."""
    candidates: list[tuple[int, str, str]] = []  # (priority, id, why)
    moves = ((engine or {}).get("motifs") or {}).get(
        "total_player_moves") or (engine or {}).get("player_moves")
    based = f", based on {moves:,} moves" if moves else ""

    allowed = _top_motif(engine, "allowed")
    missed = _top_motif(engine, "missed")
    if allowed:
        label = _MOTIF_LABELS.get(allowed["motif"], allowed["motif"])
        why = (f"You let in {label} {allowed['tagged']} times — "
               f"about {allowed['per_100_moves']:.2f} per 100 moves"
               f"{based}, the tactic you allow most.")
        if allowed["motif"] in _KING_MOTIFS:
            candidates.append((10, "king_safety_first", why))
        else:
            candidates.append((10, "opponent_threat_check", why))
            # Paired habit; direct missed-tactic evidence (40)
            # outranks this pairing when it exists.
            candidates.append((60, "candidate_moves", why))

    conversion = (engine or {}).get("conversion") or {}
    if conversion.get("games", 0) >= 30 \
            and conversion.get("score_pct", 100) < 70:
        candidates.append((20, "simplify_when_ahead",
                           f"From clearly winning positions you took "
                           f"{conversion['score_pct']:.1f} points per "
                           f"100 games, based on "
                           f"{conversion['games']} games — the win "
                           f"needs protecting, not decorating."))

    phases = {r["label"]: r for r in _rows(engine, "by_phase")}
    overall = (_rows(engine, "overall") or [None])[0]
    middle = phases.get("middlegame")
    if middle and overall and middle.get("moves", 0) >= 500 \
            and overall.get("blunders_per_100") \
            and middle["blunders_per_100"] \
            >= 1.5 * overall["blunders_per_100"]:
        why = (f"The middlegame is where moves leak: "
               f"{middle['blunders_per_100']:.1f} big slips per 100 "
               f"moves there vs {overall['blunders_per_100']:.1f} "
               f"overall, based on {middle['moves']:,} middlegame "
               f"moves.")
        candidates.append((30, "improve_worst_piece", why))
        candidates.append((35, "prophylaxis", why))

    if missed:
        label = _MOTIF_LABELS.get(missed["motif"], missed["motif"])
        candidates.append((40, "candidate_moves",
                           f"{label.capitalize()} were there for you "
                           f"{missed['tagged']} times — about "
                           f"{missed['per_100_moves']:.2f} per 100 "
                           f"moves{based} — and went unplayed."))

    king_rows = [r for r in ((engine or {}).get("motifs") or {})
                 .get("allowed") or []
                 if r.get("motif") in _KING_MOTIFS and r.get("tagged")]
    if king_rows and not (allowed and allowed["motif"] in _KING_MOTIFS):
        tagged = sum(r["tagged"] for r in king_rows)
        per_100 = sum(r["per_100_moves"] for r in king_rows)
        if per_100 >= 0.10:
            candidates.append((50, "king_safety_first",
                               f"Mate threats against your king got "
                               f"in {tagged} times — about "
                               f"{per_100:.2f} per 100 moves{based}."))

    # Forward pressure only when attacking signals cluster: missed
    # hanging pieces/forks at a real rate AND outrunning what you
    # allow, so pushing forward isn't feeding the main leak.
    missed_attack = [r for r in ((engine or {}).get("motifs") or {})
                     .get("missed") or []
                     if r.get("motif") in ("hanging_piece", "fork")
                     and r.get("tagged")]
    attack_rate = sum(r["per_100_moves"] for r in missed_attack)
    if attack_rate >= 0.50 and missed \
            and (not allowed
                 or missed["per_100_moves"] > allowed["per_100_moves"]):
        candidates.append((55, "forward_pressure",
                           f"Attacking chances cluster in your "
                           f"games: missed hanging pieces and forks "
                           f"add up to about {attack_rate:.2f} per "
                           f"100 moves{based}, more than you let in "
                           f"— the signals say push, carefully."))

    save = (engine or {}).get("save") or {}
    if save.get("games", 0) >= 30 and save.get("score_pct", 0) >= 30.0:
        candidates.append((70, "fight_back",
                           f"A strength to keep: from clearly losing "
                           f"positions you still take "
                           f"{save['score_pct']:.1f} points per 100 "
                           f"games, based on {save['games']} games."))

    candidates.sort(key=lambda item: item[0])
    picked: list[dict] = []
    seen: set[str] = set()
    for _, principle_id, why in candidates:
        if principle_id in seen:
            continue
        seen.add(principle_id)
        role = "primary" if not picked else "supporting"
        picked.append(_selected(principle_id, role, why))
        if len(picked) == 3:
            break
    return {
        "primary": picked[0] if picked else None,
        "supporting": picked[1:],
        "attribution": ATTRIBUTION,
        "note": (None if picked else
                 "No engine/motif diagnosis yet, so no principle is "
                 "chosen for you here — run the engine + motifs "
                 "analysis and this picks itself from your numbers."),
    }
