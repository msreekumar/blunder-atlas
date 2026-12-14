"""Layer 3 — drills generated from your own classified motif positions.

Selection is balanced across motif/direction buckets (weighted toward
the leaks that dominate real play: allowed hanging pieces and forks,
then missed tactics), middlegame-weighted, deduplicated by position
and (softly) by game, preferring clear large win%-loss examples.

Answer checking accepts the engine best move in SAN or UCI. If a
candidate carries evaluated alternative moves (``accepted_moves`` with
a win% loss each), any alternative within the stated tolerance of the
best move is also accepted; without that eval data we do not guess
that another move was good enough.

Spaced repetition is SM-2-lite, persisted as JSON on the local machine
only (default ``data/drills-state.json``, gitignored). The generated
HTML page mirrors the same update rules in the browser and can export
the updated state file for the CLI to pick up.
"""
from __future__ import annotations

import hashlib
import html
import json
import re
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path

from .principles import principle_for_drill

# Bucket weights for balanced selection. Allowed tactics outweigh
# missed ones (the defensive check is the bigger leak in practice);
# hanging piece / fork / pin dominate within each direction.
BUCKET_WEIGHTS = {
    ("allowed", "hanging_piece"): 22,
    ("allowed", "fork"): 18,
    ("missed", "hanging_piece"): 10,
    ("missed", "fork"): 8,
    ("allowed", "pin"): 10,
    ("missed", "pin"): 5,
    ("allowed", "discovered_attack"): 5,
    ("missed", "discovered_attack"): 4,
    ("missed", "missed_mate"): 4,
    ("allowed", "skewer"): 4,
    ("missed", "skewer"): 3,
    ("allowed", "allowed_mate"): 3,
    ("allowed", "back_rank_mate"): 3,
    ("missed", "back_rank_mate"): 3,
    ("allowed", "trapped_piece"): 2,
    ("missed", "trapped_piece"): 2,
    ("allowed", "overloaded_defender"): 1,
    ("missed", "overloaded_defender"): 1,
}
_PHASE_BONUS = {"middlegame": 15.0, "endgame": 5.0, "opening": 0.0}
DEFAULT_TOLERANCE_PP = 5.0

_PROMPTS = {
    "allowed": (
        "Find a move that doesn't allow the tactic. Before moving, run "
        "the check: what is en prise, and what forks/pins exist after "
        "my move?"
    ),
    "missed": "Find the tactic — the engine's best move wins material "
              "or mates here. What did you miss?",
}


def _chess():
    try:
        import chess
    except ImportError as e:  # pragma: no cover - exercised via CLI
        raise ImportError(
            "drill legality checks need python-chess — install with: "
            'pip install "blunder-atlas[engine]"'
        ) from e
    return chess


def drill_id(candidate: dict) -> str:
    key = "|".join(str(candidate.get(k) or "") for k in
                   ("fen_before", "played_san", "best_san", "game_id"))
    return hashlib.sha1(key.encode()).hexdigest()[:12]


def _score(candidate: dict) -> float:
    return (float(candidate.get("win_loss_pp") or 0)
            + _PHASE_BONUS.get(candidate.get("phase"), 0.0))


def _uci_for_san(fen: str, san: str | None) -> str | None:
    if not san:
        return None
    try:
        chess = _chess()
        board = chess.Board(fen)
        return board.parse_san(san).uci()
    except Exception:
        return None


def make_drill(candidate: dict) -> dict:
    direction = candidate["primary_direction"]
    motif = candidate["primary_motif"]
    fen = candidate["fen_before"]
    tags = candidate.get(direction) or []
    evidence = [t["evidence"] for t in tags if t.get("evidence")]
    accepted = []
    for alt in candidate.get("accepted_moves") or []:
        if isinstance(alt, dict) and (alt.get("san") or alt.get("uci")):
            accepted.append({
                "san": alt.get("san"),
                "uci": alt.get("uci") or _uci_for_san(fen, alt.get("san")),
                "win_loss_pp": alt.get("win_loss_pp"),
            })
    return {
        "id": drill_id(candidate),
        "fen": fen,
        "side_to_move": candidate.get("color")
        or ("white" if " w " in fen else "black"),
        "motif": motif,
        "direction": direction,
        "prompt": _PROMPTS[direction],
        "principle": principle_for_drill(motif, direction),
        "move_number": candidate.get("move_number"),
        "phase": candidate.get("phase"),
        "opening": candidate.get("opening"),
        "played_san": candidate.get("played_san"),
        "best_san": candidate.get("best_san"),
        "best_uci": candidate.get("best_uci")
        or _uci_for_san(fen, candidate.get("best_san")),
        "punishment_san": candidate.get("opp_best_san"),
        "opp_played_san": candidate.get("opp_played_san"),
        "evidence": evidence,
        "win_loss_pp": candidate.get("win_loss_pp"),
        "classification": candidate.get("classification"),
        "game_id": candidate.get("game_id"),
        "accepted_moves": accepted,
        "tolerance_pp": candidate.get("tolerance_pp", DEFAULT_TOLERANCE_PP),
    }


def select_drills(candidates: list[dict], count: int = 20) -> list[dict]:
    """Balanced selection from classified motif moves.

    Weighted round-robin across (direction, motif) buckets; within a
    bucket, highest score first (win% loss + middlegame bonus). One
    drill per game and per position in the first pass; the per-game
    cap is relaxed only if needed to fill the requested count."""
    buckets: dict[tuple, list[dict]] = defaultdict(list)
    seen_fens: set[str] = set()
    for c in candidates:
        motif, direction = c.get("primary_motif"), c.get("primary_direction")
        if not motif or motif == "other" or direction not in _PROMPTS:
            continue
        if not c.get("fen_before") or not c.get("best_san"):
            continue
        # Dedupe by position (board/side/castling/en-passant), ignoring
        # the halfmove/fullmove counters.
        pos_key = " ".join(c["fen_before"].split()[:4])
        if pos_key in seen_fens:
            continue
        seen_fens.add(pos_key)
        buckets[(direction, motif)].append(c)
    for rows in buckets.values():
        rows.sort(key=_score, reverse=True)

    weights = {b: BUCKET_WEIGHTS.get(b, 1) for b in buckets}
    total_weight = sum(weights.values()) or 1
    picked: list[dict] = []
    picked_ids: set[str] = set()
    games_used: Counter = Counter()
    credit: Counter = Counter()

    def take(bucket, per_game_cap):
        for c in buckets[bucket]:
            cid = drill_id(c)
            if cid in picked_ids:
                continue
            if per_game_cap and games_used[c.get("game_id")] >= per_game_cap:
                continue
            picked.append(c)
            picked_ids.add(cid)
            games_used[c.get("game_id")] += 1
            return True
        return False

    # Guarantee representation for the major buckets (weight >= 8:
    # allowed/missed hanging, fork, pin) when the count allows it,
    # then weighted fill. Rare motifs still enter via the weights,
    # but a 20-drill set stays focused on the main leaks.
    major = [b for b in buckets if weights[b] >= 8]
    if count >= len(major):
        for bucket in sorted(major, key=lambda b: -weights[b]):
            if len(picked) < count:
                take(bucket, 1)
    for per_game_cap in (1, None):
        while len(picked) < count:
            live = [b for b in buckets
                    if any(drill_id(c) not in picked_ids
                           and (not per_game_cap
                                or games_used[c.get("game_id")] < per_game_cap)
                           for c in buckets[b])]
            if not live:
                break
            for b in live:
                credit[b] += weights[b] / total_weight
            bucket = max(live, key=lambda b: credit[b])
            if take(bucket, per_game_cap):
                credit[bucket] -= 1
            else:  # pragma: no cover - live check prevents this
                break
        if len(picked) >= count:
            break
    return [make_drill(c) for c in picked[:count]]


# --- answer checking -------------------------------------------------------

_UCI_RE = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")


def normalize_move(text: str) -> str:
    """Normalize SAN/UCI for comparison: castling zeros, check/mate
    suffixes, spacing, and case are ignored."""
    s = (text or "").strip().replace(" ", "").replace("0", "O")
    s = s.rstrip("+#!?")
    return s.lower()


def check_answer(drill: dict, guess: str,
                 tolerance_pp: float | None = None) -> bool:
    g = normalize_move(guess)
    if not g:
        return False
    if g in (normalize_move(drill.get("best_san") or ""),
             normalize_move(drill.get("best_uci") or "")):
        return True
    tol = DEFAULT_TOLERANCE_PP if tolerance_pp is None else tolerance_pp
    for alt in drill.get("accepted_moves") or []:
        loss = alt.get("win_loss_pp")
        if loss is None or float(loss) > tol:
            continue
        if g in (normalize_move(alt.get("san") or ""),
                 normalize_move(alt.get("uci") or "")):
            return True
    return False


def verify_drills(drills: list[dict]) -> list[str]:
    """Legality check with python-chess: best and played moves must be
    legal in the drill position; the punishment must be legal after
    the played move. Returns a list of problems (empty = all legal)."""
    chess = _chess()
    problems = []
    for i, d in enumerate(drills, 1):
        try:
            board = chess.Board(d["fen"])
        except Exception as e:
            problems.append(f"drill {i}: bad FEN ({e})")
            continue
        for label, san in (("best", d.get("best_san")),
                           ("played", d.get("played_san"))):
            if san:
                try:
                    board.parse_san(san)
                except Exception:
                    problems.append(f"drill {i}: {label} move {san!r} "
                                    "not legal in position")
        if d.get("punishment_san") and d.get("played_san"):
            try:
                after = board.copy()
                after.push_san(d["played_san"])
                after.parse_san(d["punishment_san"])
            except Exception:
                problems.append(
                    f"drill {i}: punishment {d['punishment_san']!r} not "
                    "legal after played move")
    return problems


# --- spaced repetition (SM-2-lite) -----------------------------------------

def empty_state() -> dict:
    return {"version": 1, "drills": {}}


def load_state(path: str | Path) -> dict:
    p = Path(path)
    if not p.exists():
        return empty_state()
    try:
        state = json.loads(p.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return empty_state()
    if not isinstance(state, dict) or "drills" not in state:
        return empty_state()
    return state


def save_state(path: str | Path, state: dict) -> None:
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(state, indent=2), encoding="utf-8")


def register_drills(state: dict, drills: list[dict],
                    today: date | None = None) -> dict:
    """Add new drills to the state as due today; existing entries keep
    their schedule."""
    today = today or date.today()
    for d in drills:
        state["drills"].setdefault(d["id"], {
            "interval_days": 0, "ease": 2.5, "repetitions": 0,
            "lapses": 0, "last_result": None, "last_reviewed": None,
            "due": today.isoformat(),
            "motif": d["motif"], "direction": d["direction"],
        })
    return state


def update_srs(state: dict, drill_key: str, correct: bool,
               today: date | None = None) -> dict:
    """One SM-2-lite review: correct grows the interval (1d, 3d, then
    interval x ease) and nudges ease up; wrong resets to tomorrow,
    drops ease (floor 1.3), and counts a lapse."""
    today = today or date.today()
    entry = state["drills"].setdefault(drill_key, {
        "interval_days": 0, "ease": 2.5, "repetitions": 0, "lapses": 0,
        "last_result": None, "last_reviewed": None,
        "due": today.isoformat(),
    })
    if correct:
        entry["repetitions"] += 1
        if entry["repetitions"] == 1:
            entry["interval_days"] = 1
        elif entry["repetitions"] == 2:
            entry["interval_days"] = 3
        else:
            entry["interval_days"] = max(
                1, round(entry["interval_days"] * entry["ease"]))
        entry["ease"] = min(2.8, round(entry["ease"] + 0.1, 2))
        entry["last_result"] = "correct"
    else:
        entry["repetitions"] = 0
        entry["interval_days"] = 1
        entry["ease"] = max(1.3, round(entry["ease"] - 0.2, 2))
        entry["lapses"] += 1
        entry["last_result"] = "wrong"
    entry["last_reviewed"] = today.isoformat()
    entry["due"] = (today + timedelta(days=entry["interval_days"])).isoformat()
    return entry


def due_drills(state: dict, drills: list[dict],
               today: date | None = None) -> list[dict]:
    """Drills due today or earlier (new drills count as due), most
    overdue first."""
    today = today or date.today()
    out = []
    for d in drills:
        entry = state["drills"].get(d["id"])
        due = entry["due"] if entry else today.isoformat()
        if due <= today.isoformat():
            out.append((due, d))
    out.sort(key=lambda pair: pair[0])
    return [d for _, d in out]


# --- HTML drill page --------------------------------------------------------

_CSS = """
body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;margin:0;
 background:#14161a;color:#eee}
main{max-width:760px;margin:auto;padding:24px 16px 48px}
h1{font-size:28px;margin:0 0 8px}.sub{color:#bbb;line-height:1.5}
.card{background:#1e2128;border:1px solid #333;border-radius:16px;
 padding:18px;margin:18px 0}
.board{display:grid;grid-template-columns:repeat(8,1fr);
 width:min(100%,480px);aspect-ratio:1;margin:14px auto;
 border-radius:8px;overflow:hidden}
.sq{display:flex;align-items:center;justify-content:center;
 font-size:clamp(28px,8vw,44px);line-height:1;position:relative}
.light{background:#ecd8b0;color:#111}.dark{background:#b58863;color:#111}
.coord{position:absolute;left:3px;top:2px;font-size:10px;opacity:.65}
input{padding:10px;border-radius:8px;border:1px solid #555;background:#111;
 color:#fff;font-size:16px;width:150px}
button{padding:10px 14px;border-radius:8px;border:0;background:#d8a94e;
 color:#111;font-weight:650;cursor:pointer;margin:6px 6px 0 0}
button.secondary{background:#333a45;color:#eee}
.answer{display:none;margin-top:12px;line-height:1.55;background:#171a20;
 padding:12px;border-radius:10px}
.feedback{margin-top:8px;min-height:1.2em}
a{color:#e8c476}.tag{color:#e8c476;font-weight:650}
.progress{height:8px;background:#262b34;border-radius:4px;overflow:hidden}
.progress>div{height:100%;background:#d8a94e;transition:width .2s}
"""

_JS = r"""
const glyph={K:'♔',Q:'♕',R:'♖',B:'♗',N:'♘',P:'♙',
 k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'};
let idx=0, score=0, answered=new Set(), revealed=new Set();
const norm=s=>(s||'').trim().replace(/ /g,'').replace(/0/g,'O')
  .replace(/[+#!?]+$/,'').toLowerCase();
function board(fen,color){
 const rows=fen.split(' ')[0].split('/'); let cells=[];
 rows.forEach((row,r)=>{let f=0; for(const ch of row){
   if(/\d/.test(ch)){for(let i=0;i<+ch;i++)cells.push({p:'',r,f:f++})}
   else cells.push({p:ch,r,f:f++})}});
 if(color==='black') cells=cells.slice().reverse();
 return '<div class="board">'+cells.map(c=>{
   const file='abcdefgh'[c.f], rank=8-c.r;
   return `<div class="sq ${(c.r+c.f)%2?'dark':'light'}">`+
     `<span class="coord">${file}${rank}</span>${glyph[c.p]||''}</div>`;
 }).join('')+'</div>';
}
function accepted(d,g){
 if(g===norm(d.best_san)||g===norm(d.best_uci)) return true;
 return (d.accepted_moves||[]).some(a=>
   a.win_loss_pp!=null && a.win_loss_pp<=(d.tolerance_pp??5) &&
   (g===norm(a.san)||g===norm(a.uci)));
}
function updateSrs(id,correct){
 const today=new Date().toISOString().slice(0,10);
 const e=state.drills[id]||(state.drills[id]={interval_days:0,ease:2.5,
   repetitions:0,lapses:0,last_result:null,last_reviewed:null,due:today});
 if(correct){e.repetitions++;
   e.interval_days=e.repetitions===1?1:e.repetitions===2?3:
     Math.max(1,Math.round(e.interval_days*e.ease));
   e.ease=Math.min(2.8,Math.round((e.ease+0.1)*100)/100);
   e.last_result='correct';}
 else{e.repetitions=0;e.interval_days=1;
   e.ease=Math.max(1.3,Math.round((e.ease-0.2)*100)/100);
   e.lapses++;e.last_result='wrong';}
 e.last_reviewed=today;
 const due=new Date(); due.setDate(due.getDate()+e.interval_days);
 e.due=due.toISOString().slice(0,10);
 try{localStorage.setItem('blunder-atlas-drills-state',
   JSON.stringify(state));}catch(_){}
}
function render(){
 const d=drills[idx];
 document.getElementById('bar').style.width=
   (100*answered.size/drills.length)+'%';
 document.getElementById('meta').textContent=
   `Drill ${idx+1} of ${drills.length} · score ${score}/${answered.size}`+
   ` answered`;
 const label=(d.direction==='allowed'?'Defend — don\'t let in ':'Find the shot — ')+
   d.motif.replace(/_/g,' ');
 document.getElementById('card').innerHTML=`
  <div><span class="tag">${label}</span> · Move ${d.move_number??''},
   ${d.side_to_move} to move · ${d.phase??''}</div>
  <div class="sub">${d.opening??''}</div>
  <p>${d.prompt}</p>
  ${board(d.fen,d.side_to_move)}
  <label>Your move <input id="guess" placeholder="SAN or UCI, e.g. Qxd4"
   autocomplete="off"></label>
  <div><button onclick="check()">Check</button>
  <button class="secondary" onclick="reveal(false)">Reveal</button>
  <button class="secondary" onclick="move(-1)">← Prev</button>
  <button class="secondary" onclick="move(1)">Next →</button></div>
  <div class="feedback" id="fb"></div>
  <div class="answer" id="ans"></div>`;
 const input=document.getElementById('guess');
 input.focus();
 input.addEventListener('keydown',e=>{if(e.key==='Enter')check();});
 if(revealed.has(idx)) showAnswer();
}
function showAnswer(){
 const d=drills[idx];
 const ev=(d.evidence||[]).join('; ');
 document.getElementById('ans').style.display='block';
 document.getElementById('ans').innerHTML=
  `<b>Engine move: ${d.best_san}</b><br>You played <b>${d.played_san}</b>`+
  (d.punishment_san?`, allowing <b>${d.punishment_san}</b>`:'')+
  ` — that move dropped your winning chances by about ${Math.round(d.win_loss_pp)} points. It happens to everyone; the check is how we make it rarer.`+
  (ev?`<br>Why: ${ev}.`:'')+
  (d.principle?`<br>Principle: <b>${d.principle.name}</b> — <i>${d.principle.question}</i>`:'')+
  (d.game_id&&d.game_id.startsWith('http')?
    `<br><a href="${d.game_id}">Original game</a>`:'');
}
function check(){
 const d=drills[idx];
 const g=norm(document.getElementById('guess').value);
 const ok=accepted(d,g);
 const fb=document.getElementById('fb');
 if(!answered.has(idx)){
   answered.add(idx);
   if(ok)score++;
   updateSrs(d.id,ok);
 }
 fb.textContent=ok?'✓ Yes — that\'s the move. Notice what your check caught.':
   'Not quite — no shame, this is exactly the rep. Run the check once more, or reveal and see the idea.';
 if(ok){revealed.add(idx);showAnswer();}
 renderMeta();
}
function renderMeta(){
 document.getElementById('bar').style.width=
   (100*answered.size/drills.length)+'%';
 document.getElementById('meta').textContent=
   `Drill ${idx+1} of ${drills.length} · score ${score}/${answered.size}`+
   ` answered`;
}
function reveal(countWrong=true){
 if(countWrong&&!answered.has(idx)){
   answered.add(idx);updateSrs(drills[idx].id,false);}
 revealed.add(idx);showAnswer();renderMeta();
}
function move(delta){
 idx=Math.min(drills.length-1,Math.max(0,idx+delta));render();
}
function exportState(){
 const blob=new Blob([JSON.stringify(state,null,2)],
   {type:'application/json'});
 const a=document.createElement('a');
 a.href=URL.createObjectURL(blob);
 a.download='drills-state.json';a.click();
 URL.revokeObjectURL(a.href);
}
try{const saved=localStorage.getItem('blunder-atlas-drills-state');
 if(saved){const parsed=JSON.parse(saved);
   if(parsed&&parsed.drills)state=parsed;}}catch(_){}
render();
"""


def render_drills_html(drills: list[dict], player_label: str = "player",
                       state: dict | None = None) -> str:
    """Self-contained drill page: board from FEN (flipped for Black),
    guess in SAN or UCI, check/reveal, session score, prev/next,
    motif explanation after reveal, SM-2-lite state export. No
    external assets; works opened as a local file."""
    state = state or empty_state()
    comp = Counter((d["direction"], d["motif"]) for d in drills)
    comp_text = ", ".join(
        f"{n} {direction} {motif.replace('_', ' ')}"
        for (direction, motif), n in comp.most_common())
    data = json.dumps(drills).replace("</", "<\\/")
    state_json = json.dumps(state).replace("</", "<\\/")
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Blunder Atlas drills — {html.escape(player_label)}</title>
<style>{_CSS}</style></head><body><main>
<h1>Drills from your own games</h1>
<p class="sub">Blunder Atlas — your personal chess coach, trained on your own games.</p>
<p class="sub">{len(drills)} positions from {html.escape(player_label)}'s
own games: {html.escape(comp_text)}. These are reps, not a test of
worth — every position here is one a strong move was available.
Defensive drills train the pre-move check — <b>what is en prise, and
what forks/pins exist after my move?</b> Attacking drills ask you to
find the shot that was there. Type the move in SAN or UCI, or reveal
and learn the idea. Pattern labels are educated guesses, not ground
truth.</p>
<p class="sub">Spaced repetition (SM-2-lite) updates as you answer and
is kept in this browser; use <b>Export state</b> to save
<code>drills-state.json</code> into your <code>data/</code> folder so
the CLI can schedule due drills. State never leaves your machine.</p>
<div class="progress"><div id="bar" style="width:0%"></div></div>
<p class="sub" id="meta"></p>
<section class="card" id="card"></section>
<button class="secondary" onclick="exportState()">Export state</button>
<script>
const drills={data};
let state={state_json};
{_JS}
</script></main></body></html>
"""


def composition(drills: list[dict]) -> dict:
    return {
        "total": len(drills),
        "by_direction_motif": {
            f"{direction}:{motif}": n
            for (direction, motif), n in Counter(
                (d["direction"], d["motif"]) for d in drills).most_common()
        },
        "by_phase": dict(Counter(d.get("phase") for d in drills)),
        "by_color": dict(Counter(d["side_to_move"] for d in drills)),
        "games": len({d.get("game_id") for d in drills}),
    }
