"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n).toLocaleString("en-US");
const pct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);
const signed = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${Number(v).toFixed(1)}`);
const flag = (b) => (b.small_sample
  ? ' <span class="small-flag" title="Based on few games — treat as a hint">⚠</span>' : "");
const ci = (b) => `${b.ci_low.toFixed(1)}–${b.ci_high.toFixed(1)}`;


/* Thinking principles (v0.8 mirror of docs demo; Layer-0 basis). */
const PRINCIPLES_ATTRIBUTION =
  "Thinking habits inspired by GM Igor Smirnov's thinking-system " +
  "approach, paraphrased in our own words and chosen from your " +
  "numbers — not course material. On this page the choice uses " +
  "your game patterns only; the local app also uses engine and " +
  "tactic-motif diagnosis.";
const PRINCIPLES = [
  { id: "opponent_threat_check", name: "Ask what your opponent wants",
    question: "What does my opponent want to do next — and what is en prise after my move?",
    explanation: "Before settling on a move, look at the position from the other side: their checks, captures, forks and pins after your move. Most allowed tactics are visible one breath before they happen." },
  { id: "candidate_moves", name: "Name your candidate moves",
    question: "What are my 2–3 candidate moves — and what is the opponent's best reply to each?",
    explanation: "Don't play the first move that looks fine. Name a short list, then test each against the reply you'd least like to see. The habit finds shots you were missing and filters moves that walk into one." },
  { id: "improve_worst_piece", name: "Improve your worst piece",
    question: "Which of my pieces is doing the least — and where would it be happy?",
    explanation: "When there is no tactic, the middlegame question is simple: find the piece with no job and give it one. Quiet improvement beats forcing moves that aren't there." },
  { id: "prophylaxis", name: "Stop their plan before it starts",
    question: "What is my opponent planning — and can I make it harder before improving my own position?",
    explanation: "Prophylaxis is one move spent on their idea so your next three moves are free. Especially in the middlegame, preventing counterplay is often stronger than creating your own." },
  { id: "simplify_when_ahead", name: "When ahead, simplify and squeeze",
    question: "I'm better — which trade kills their counterplay and makes the win boring?",
    explanation: "A winning position doesn't need brilliance; it needs fewer chances for the opponent. Trade pieces (not pawns), restrict their active pieces, then push. Boring is good." },
  { id: "fight_back", name: "When worse, stay resourceful",
    question: "I'm worse — what is my most annoying, hardest-to-refute try?",
    explanation: "Losing positions are saved by making the opponent solve problems: active pieces, tricky threats, no free simplifications for them. Keep asking questions until the end." },
  { id: "king_safety_first", name: "King safety before adventure",
    question: "Is my king safe — castled, with luft and a covered back rank — before I attack or grab?",
    explanation: "An exposed king turns every tactic into a mate threat. Castle early, mind the back rank, and don't open lines toward your own king for a pawn." },
  { id: "forward_pressure", name: "Forward pressure, only when signals cluster",
    question: "Do several signals point the same way — lead in development, their king exposed, a target to hit — before I push forward?",
    explanation: "Moving forward and creating a threat is powerful when the position backs it up, and just loosening when it doesn't. Attack when the signals cluster; improve pieces when they don't." },
];
const PRINCIPLE_BY_ID = Object.fromEntries(PRINCIPLES.map((p) => [p.id, p]));

function selectPrinciples(summary) {
  const s = summary?.sections || {};
  const overall = (s.overall || [])[0] || null;
  const candidates = []; // [priority, id, why]
  const fmtN = (n) => Number(n).toLocaleString("en-US");
  // Mate losses: the clearest Layer-0 king-safety signal.
  const mateRow = (s.by_termination || []).find((r) => r.label === "checkmated");
  if (overall && mateRow && overall.losses >= 30) {
    const share = (100 * mateRow.losses) / overall.losses;
    if (share >= 35) {
      candidates.push([10, "king_safety_first",
        `${share.toFixed(0)}% of your losses end in checkmate (${fmtN(mateRow.losses)} of ${fmtN(overall.losses)} losses, based on ${fmtN(overall.n)} games) — king safety and back-rank checks are the habit to build first.`]);
    }
  }
  // Steadiness after a loss.
  const afterLoss = (s.after_previous || []).find((r) => r.label === "after a L");
  if (overall && afterLoss && afterLoss.n >= 100 &&
      afterLoss.score_pct <= overall.score_pct - 5) {
    candidates.push([20, "candidate_moves",
      `After a loss you score ${afterLoss.score_pct.toFixed(1)} points per 100 games vs ${overall.score_pct.toFixed(1)} overall, based on ${fmtN(afterLoss.n)} games — naming candidates and their best replies slows the spiral down.`]);
  }
  // Weak window vs strong window.
  const dayparts = (s.by_daypart_vs_expected || [])
    .filter((r) => r.n >= 100 && r.residual_pp != null);
  if (dayparts.length) {
    const worst = dayparts.reduce((a, b) => (b.residual_pp < a.residual_pp ? b : a));
    const best = dayparts.reduce((a, b) => (b.residual_pp > a.residual_pp ? b : a));
    if (worst.residual_pp <= -1 && worst.label !== best.label) {
      candidates.push([30, "opponent_threat_check",
        `In your ${worst.label} window you score about ${Math.abs(worst.residual_pp).toFixed(0)} fewer points per 100 games than ratings predicted, based on ${fmtN(worst.n)} games — tired chess lets tactics in, so the opponent-threat check matters most there.`]);
    }
    if (best.residual_pp >= 3) {
      candidates.push([60, "forward_pressure",
        `Your ${best.label} chess runs about ${Math.abs(best.residual_pp).toFixed(0)} extra points per 100 games above expectation, based on ${fmtN(best.n)} games — when you're fresh, your signals cluster; trust forward play then.`]);
    }
  }
  // Leaking opening -> worst piece / plan.
  const leaking = (s.by_opening || []).filter((r) => r.n >= 30 && r.score_pct < 45)
    .sort((a, b) => a.score_pct - b.score_pct)[0];
  if (leaking) {
    candidates.push([40, "improve_worst_piece",
      `${leaking.label} scores ${leaking.score_pct.toFixed(1)} points per 100 games, based on ${fmtN(leaking.n)} games — usually one piece is left without a job in that structure.`]);
  }
  // Colour gap -> prophylaxis with the weaker colour.
  const colors = Object.fromEntries((s.by_color || []).map((r) => [r.label, r]));
  if (colors.white && colors.black && colors.white.n >= 100 && colors.black.n >= 100) {
    const gap = Math.abs(colors.white.score_pct - colors.black.score_pct);
    if (gap >= 6) {
      const weaker = colors.white.score_pct < colors.black.score_pct ? "White" : "Black";
      const row = weaker === "White" ? colors.white : colors.black;
      candidates.push([50, "prophylaxis",
        `As ${weaker} you score ${row.score_pct.toFixed(1)} points per 100 games, based on ${fmtN(row.n)} games — a ${gap.toFixed(0)}-point gap to your other colour. With ${weaker}, stop their plan first, then improve.`]);
    }
  }
  // Fighting back as a strength (steadiness), supporting slot.
  if (overall && afterLoss && afterLoss.n >= 100 &&
      afterLoss.score_pct >= overall.score_pct - 1) {
    candidates.push([70, "fight_back",
      `A strength to keep: after a loss you still score ${afterLoss.score_pct.toFixed(1)} points per 100 games, based on ${fmtN(afterLoss.n)} games. You stay resourceful — opponents have to finish you off.`]);
  }
  candidates.sort((a, b) => a[0] - b[0]);
  const picked = [];
  const seen = new Set();
  for (const [, id, why] of candidates) {
    if (seen.has(id)) continue;
    seen.add(id);
    const base = PRINCIPLE_BY_ID[id];
    picked.push({ ...base, role: picked.length ? "supporting" : "primary", why });
    if (picked.length === 3) break;
  }
  return {
    primary: picked[0] || null,
    supporting: picked.slice(1),
    attribution: PRINCIPLES_ATTRIBUTION,
    basis: "Layer-0 game patterns (no engine data on this page)",
    note: picked.length ? null :
      "Not enough pattern data yet to choose a principle honestly — play more games and this picks itself from your numbers.",
  };
}


/* Coach-voice summary (presentation only; mirrors coach.py rules).
   Strengths are earned from data with samples cited — never generic. */
function coachSummary(summary) {
  const s = summary.sections;
  const overall = s.overall[0];
  const strengths = [];
  if (overall && overall.residual_pp != null && overall.residual_pp >= 1 && overall.n >= 100) {
    strengths.push({ title: "You outscore your rating",
      evidence: `${overall.score_pct.toFixed(1)} points per 100 games — about ${Math.abs(overall.residual_pp).toFixed(0)} extra points per 100 than the ratings predicted, based on ${overall.n.toLocaleString("en-US")} games.` });
  }
  const dayparts = (s.by_daypart_vs_expected || []).filter((r) => r.n >= 100 && r.residual_pp != null);
  const bestDay = dayparts.length ? dayparts.reduce((a, b) => (b.residual_pp > a.residual_pp ? b : a)) : null;
  if (bestDay && bestDay.residual_pp >= 3) {
    strengths.push({ title: `Your ${bestDay.label} chess is genuinely strong`,
      evidence: `${bestDay.score_pct.toFixed(1)} points per 100 games in that window — about ${Math.abs(bestDay.residual_pp).toFixed(0)} extra points per 100 than the ratings predicted, based on ${bestDay.n.toLocaleString("en-US")} games.` });
  }
  const acc = summary.mean_player_accuracy;
  if (acc != null && (summary.accuracy_games || 0) >= 50 && acc >= 80) {
    strengths.push({ title: acc >= 85 ? "Your move quality is elite"
      : "Your move quality is a strength",
      evidence: `Average accuracy ${acc.toFixed(1)} across ${summary.accuracy_games.toLocaleString("en-US")} games reporting it.` });
  }
  const openings = (s.by_opening || []).filter((r) => r.n >= 50 &&
    !/^(undefined|unknown|none|null|n\/?a|other|misc)/i.test(r.label));
  if (openings.length) {
    const best = openings.reduce((a, b) => (b.score_pct > a.score_pct ? b : a));
    if (best.score_pct >= 55) {
      strengths.push({ title: `${best.label} suits you`,
        evidence: `${best.score_pct.toFixed(1)} points per 100 games with it, based on ${best.n.toLocaleString("en-US")} games. Keep trusting it.` });
    }
  }
  const afterLoss = (s.after_previous || []).find((r) => r.label === "after a L");
  if (overall && afterLoss && afterLoss.n >= 100 && afterLoss.score_pct >= overall.score_pct - 1) {
    strengths.push({ title: "Losses don't tilt you",
      evidence: `After a loss you still score ${afterLoss.score_pct.toFixed(1)} points per 100 games (based on ${afterLoss.n.toLocaleString("en-US")} games), right at your overall ${overall.score_pct.toFixed(1)}. That steadiness is a real asset.` });
  }
  let focus = null;
  const actions = [];
  if (dayparts.length) {
    const base = overall?.residual_pp ?? 0;
    const worst = dayparts.reduce((a, b) =>
      ((base - b.residual_pp) * b.n > (base - a.residual_pp) * a.n ? b : a));
    if (base - worst.residual_pp >= 1.5 &&
        (base - worst.residual_pp) * worst.n / 100 >= 3 && bestDay) {
      focus = { title: `One focus: protect your ${worst.label} window`,
        evidence: `In that window you score about ${Math.abs(worst.residual_pp).toFixed(0)} fewer points per 100 games than the ratings predicted (based on ${worst.n.toLocaleString("en-US")} games), while ${bestDay.label} is your best chess. Same player, different hour.`,
        action: "Put your rated games in your strong window where you can, and give the weak window a hard stop. Small rule, real points." };
      actions.push(focus.action);
    }
  }
  if (!focus && openings.length) {
    const worst = (s.by_opening || []).filter((r) => r.n >= 30 &&
        !/^(undefined|unknown|none|null|n\/?a|other|misc)/i.test(r.label))
      .reduce((a, b) => (a && a.score_pct < b.score_pct ? a : b), null);
    if (worst && (worst.score_pct < 50 ||
        (worst.residual_pp ?? 0) <= -5)) {
      focus = { title: `One focus: repair ${worst.label}`,
        evidence: `${worst.score_pct.toFixed(1)} points per 100 games there, based on ${worst.n.toLocaleString("en-US")} games. One line, one idea to fix — not a whole repertoire.`,
        action: "Look at your last five losses in it. Find the first position you didn't understand. Repair that one idea." };
      actions.push(focus.action);
    }
  }
  if (bestDay && bestDay.residual_pp >= 3) {
    actions.push(`Play more of your rated chess in your ${bestDay.label} window — it's where your best chess already lives (based on ${bestDay.n.toLocaleString("en-US")} games).`);
  }
  return {
    headline: strengths.length ? "Here's what I see — the good stuff first."
                               : "Here's what I see in your games so far.",
    strengths: strengths.slice(0, 4),
    focus,
    weekly_actions: actions.slice(0, 4),
    accountability: "Come back in about four weeks and run this again. Same measures, fresh games — progress you can actually see, not a vibe.",
  };
}

const GLOSSARY = [
  ["Points scored", "Win = 1 point, draw = ½. 51.6 means 51.6 points per 100 games. Technical name: score %."],
  ["Better/worse than expected", "Points per 100 games above or below what the two ratings predicted. +9.3 means about 9 extra points per 100 games. Technical name: Elo residual (pp)."],
  ["Likely range", "The range your true level most plausibly sits in, given how many games we saw. More games, narrower range. Technical name: 95% confidence interval."],
  ["Based on X games", "How much evidence sits behind a number. ⚠ means based on few games — a hint, not a verdict. Technical name: sample size (n)."],
  ["Average move quality", "How much the engine thinks you give away on a typical move (100 = one pawn). Lower is better; rough guide only, and it depends on time control. Technical name: ACPL."],
  ["Blunder / mistake", "A blunder drops your winning chances by 20+ points, a mistake by 10+. One move, one moment — a trainable pattern."],
];

function bucketTable(rows, { residual = false } = {}) {
  if (!rows || !rows.length) return "<p>No data.</p>";
  const head = `<tr><th>Group</th><th>Based on (games)</th><th>W/D/L</th><th>Points per 100 games</th>
    <th>Likely range</th>${residual ? "<th>Expected points</th><th>Better/worse than expected</th>" : ""}</tr>`;
  const body = rows.map((b) => `<tr>
    <td>${esc(b.label)}${flag(b)}</td><td>${fmt(b.n)}</td>
    <td>${b.wins}/${b.draws}/${b.losses}</td><td>${b.score_pct.toFixed(1)}</td>
    <td>${ci(b)}</td>
    ${residual ? `<td>${b.expected_pct == null ? "—" : b.expected_pct.toFixed(1)}</td>
      <td class="${b.residual_pp >= 0 ? "pos" : "neg"}">${signed(b.residual_pp)}</td>` : ""}
    </tr>`).join("");
  return `<table>${head}${body}</table>`;
}

/* Diverging residual bars: actual minus Elo-expected, percentage points. */
function residualChart(rows) {
  const data = (rows || []).filter((b) => b.residual_pp != null);
  if (!data.length) return "";
  const W = 640, rowH = 44, H = data.length * rowH + 34;
  const labelW = 118, plotW = W - labelW - 92;
  const max = Math.max(4, ...data.map((b) => Math.abs(b.residual_pp))) * 1.15;
  const zero = labelW + plotW / 2, scale = (plotW / 2) / max;
  const parts = [`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img"
    aria-label="Better or worse than expected, by time of day">`];
  parts.push(`<line class="axis" x1="${zero}" y1="6" x2="${zero}" y2="${H - 24}"/>`);
  data.forEach((b, i) => {
    const y = 10 + i * rowH, w = Math.abs(b.residual_pp) * scale;
    const x = b.residual_pp >= 0 ? zero : zero - w;
    parts.push(`<text class="tick" x="${labelW - 8}" y="${y + 16}"
      text-anchor="end">${esc(b.label)}</text>`);
    parts.push(`<rect class="${b.residual_pp >= 0 ? "bar-pos" : "bar-neg"}"
      x="${x.toFixed(1)}" y="${y}" width="${Math.max(w, 2).toFixed(1)}"
      height="20" rx="4"><title>${esc(b.label)}: ${pct(b.score_pct)} actual
      points per 100 games vs ${b.expected_pct.toFixed(1)} expected, based on ${fmt(b.n)} games</title></rect>`);
    parts.push(`<text class="tick" x="${labelW + plotW + 8}" y="${y + 16}">
      ${signed(b.residual_pp)} · based on ${fmt(b.n)} games</text>`);
  });
  parts.push(`<text class="tick" x="${zero}" y="${H - 6}"
    text-anchor="middle">0 = exactly as ratings predicted</text></svg>`);
  return parts.join("");
}

/* Score% by hour, bars from a 35% floor so differences are visible. */
function hourChart(rows) {
  const data = rows || [];
  if (!data.length) return "";
  const W = 640, H = 230, base = H - 34, top = 14, floor = 35, ceil = 70;
  const bw = (W - 24) / 24;
  const y = (v) => base - ((Math.min(Math.max(v, floor), ceil) - floor) /
    (ceil - floor)) * (base - top);
  const parts = [`<svg class="chart" viewBox="0 0 ${W} ${H}" role="img"
    aria-label="Points per 100 games by hour of day">`];
  [40, 50, 60].forEach((v) => {
    parts.push(`<line class="grid-line" x1="12" y1="${y(v)}" x2="${W - 12}" y2="${y(v)}"/>
      <text class="tick" x="12" y="${y(v) - 4}">${v}%</text>`);
  });
  data.forEach((b, i) => {
    const x = 12 + i * bw;
    parts.push(`<rect class="bar-hour" x="${(x + 1.5).toFixed(1)}"
      y="${y(b.score_pct).toFixed(1)}" width="${(bw - 3).toFixed(1)}"
      height="${(base - y(b.score_pct)).toFixed(1)}" rx="3"
      opacity="${b.small_sample ? 0.35 : 0.92}">
      <title>${esc(b.label)}: ${b.score_pct.toFixed(1)} points per 100 games (likely range ${ci(b)}), based on ${fmt(b.n)} games</title></rect>`);
    if (i % 3 === 0) {
      parts.push(`<text class="tick" x="${(x + bw / 2).toFixed(1)}" y="${H - 16}"
        text-anchor="middle">${esc(b.label.slice(0, 2))}</text>`);
    }
  });
  parts.push(`<text class="tick" x="${W / 2}" y="${H - 2}"
    text-anchor="middle">hour of day (local) · faded = based on few games</text></svg>`);
  return parts.join("");
}

function openingsCard(rows) {
  const sorted = [...(rows || [])].sort((a, b) => b.score_pct - a.score_pct);
  if (!sorted.length) return "<p>No opening has enough games yet.</p>";
  const best = sorted.slice(0, 5);
  const worst = sorted.slice(-5).reverse()
    .filter((b) => !best.includes(b));
  return `<h4>Openings that suit you</h4>${bucketTable(best)}
          <h4>Openings to repair</h4>${bucketTable(worst)}`;
}


function coachCard(summary) {
  const c = coachSummary(summary);
  const strengths = c.strengths.length
    ? `<h3 class="strengths-h">What's already working</h3><div class="strength-grid">` +
      c.strengths.map((x) => `<div class="strength-chip"><b>✓ ${esc(x.title)}</b><span>${esc(x.evidence)}</span></div>`).join("") + "</div>"
    : "";
  const focus = c.focus
    ? `<div class="focus-box"><h3>${esc(c.focus.title)}</h3><p>${esc(c.focus.evidence)}</p><p>${esc(c.focus.action)}</p></div>`
    : "";
  const principles = selectPrinciples(summary);
  const chosen = [principles.primary, ...(principles.supporting || [])].filter(Boolean);
  const principlesHtml = chosen.length
    ? `<h3 class="principles-h">🧭 Thinking principles for your game</h3><ul class="principles">` +
      chosen.map((item) => `<li><b>${item.role === "primary" ? "Start here" : "Also train"}: ${esc(item.name)}.</b> <i>${esc(item.question)}</i> ${esc(item.why)}</li>`).join("") +
      `</ul><p class="note">${esc(principles.attribution)}</p>`
    : (principles.note ? `<p class="note">${esc(principles.note)}</p>` : "");
  return `<article class="card coach"><p class="coach-eyebrow">💬 From your coach</p>
    <h2>${esc(c.headline)}</h2>${strengths}${focus}${principlesHtml}</article>`;
}

function glossaryCard() {
  return `<article class="card glossary"><h3>How to read these numbers</h3>
    <p class="note">Plain words first; the technical name is there if you want it.</p><dl>` +
    GLOSSARY.map(([term, def]) => `<dt><b>${esc(term)}</b></dt><dd>${esc(def)}</dd>`).join("") +
    "</dl></article>";
}

/* v0.7 coach-first hierarchy (mirror of docs demo; summary-only data,
   so opening cards use buckets and drills live in the demo/local CLI). */
function openingRepairCards(summary) {
  const rows = (summary.sections.by_opening || [])
    .filter((r) => r.n >= 30 && r.score_pct < 50)
    .sort((a, b) => a.score_pct - b.score_pct || b.n - a.n).slice(0, 3);
  if (!rows.length) return `<article class="card"><h2>♟ Opening repairs</h2>
    <p>No opening with enough games is clearly leaking right now.</p></article>`;
  const cards = rows.map((r) => `<article class="card repair"><h3>${esc(r.label)}</h3>
    <p class="repair-score">${r.score_pct.toFixed(1)} points per 100 games</p>
    <p>Based on ${fmt(r.n)} games (${r.wins}W/${r.draws}D/${r.losses}L).</p>
    <p><b>One repair idea:</b> review your last five losses in this
    line, find the first position you didn't understand, and repair
    that one idea — not a memorized tree.</p></article>`).join("");
  return `<section><h2 class="section-title">♟ Opening repairs</h2>
    <div class="repair-grid">${cards}</div></section>`;
}
function weekCard(summary) {
  const c = coachSummary(summary);
  const principle = selectPrinciples(summary).primary;
  const actions = [...(principle ? [`Train your principle — ${principle.name}: ask “${principle.question}” before every move in training games.`] : []), ...c.weekly_actions,
    "Two rounds of defensive drills: before every move, ask what is en prise and what forks exist after my move."].slice(0, 5);
  const key = `blunder-atlas-week:${String(summary.player || "").toLowerCase()}`;
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch { saved = {}; }
  const items = actions.map((text, i) => `<li><label class="week-item">
    <input type="checkbox" data-week-action="a${i}" ${saved["a" + i] ? "checked" : ""}>
    <span><b>${esc(text)}</b></span></label></li>`).join("");
  const done = actions.filter((_, i) => saved["a" + i]).length;
  return `<article class="card week"><h2>📅 Your week</h2>
    <p class="week-progress" id="week-progress">${done} of ${actions.length} done</p>
    <ul class="week-list">${items}</ul></article>`;
}
function accountabilityCard() {
  const d = new Date(Date.now() + 28 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return `<article class="card accountability-card"><h2>🤝 Our deal</h2>
    <p>We re-test on ${d} — about four weeks. Come back, re-run your
    username, and we compare the same measures on fresh games.</p></article>`;
}

function render(summary) {
  const s = summary.sections;
  const o = s.overall[0];
  const period = summary.months ? `last ${summary.months} months` : "all history";
  $("dashboard").innerHTML = `
    <div class="dash-head">
      <h2>${esc(summary.player)}</h2>
      <span class="meta">based on ${fmt(summary.games)} games · ${period} ·
        times in ${esc(summary.timezone)}</span>
    </div>
    ${coachCard(summary)}
    ${weekCard(summary)}
    ${openingRepairCards(summary)}
    ${accountabilityCard()}
    <details class="numbers"><summary>See the numbers behind this</summary>
    <div class="kpis">
      <div class="kpi"><div class="label">Games reviewed</div>
        <div class="value">${fmt(summary.games)}</div>
        <div class="sub">${o.wins}W / ${o.draws}D / ${o.losses}L — your journey so far</div></div>
      <div class="kpi"><div class="label">Points scored</div>
        <div class="value">${o.score_pct.toFixed(1)}</div>
        <div class="sub">points per 100 games (win = 1, draw = ½) · likely range ${ci(o)}</div></div>
      <div class="kpi"><div class="label">Better/worse than expected</div>
        <div class="value ${o.residual_pp >= 0 ? "pos" : "neg"}">${signed(o.residual_pp)}</div>
        <div class="sub">extra points per 100 games vs what the ratings predicted</div></div>
      <div class="kpi"><div class="label">Average move accuracy</div>
        <div class="value">${summary.mean_player_accuracy ?? "—"}</div>
        <div class="sub">${summary.accuracy_games
          ? `based on ${fmt(summary.accuracy_games)} games reporting it`
          : "not reported for these games"}</div></div>
    </div>
    <div class="grid2">
      <article class="card"><h3>🕐 When you play best — and toughest</h3>
        <p class="note"><b>What this means:</b> extra points per 100
        games vs what the ratings predicted, by time of day.
        <b>What to do:</b> rated games in your strong window; a hard
        stop in the tough one.</p>
        ${residualChart(s.by_daypart_vs_expected)}
        ${bucketTable(s.by_daypart_vs_expected, { residual: true })}
      </article>
      <article class="card"><h3>Points by hour of day</h3>
        <p class="note">Hover a bar for how many games it is based
        on and its likely range. Faded bars are based on few games.</p>
        ${hourChart(s.by_hour)}
        ${bucketTable(s.by_weekday)}
      </article>
    </div>
    <div class="grid2">
      <article class="card"><h3>♟ Openings (based on 20+ games)</h3>
          <p class="note"><b>What to do:</b> keep trusting the top lines; repair one idea in a leaking line.</p>
        ${openingsCard(s.by_opening)}</article>
      <article class="card"><h3>White, Black, and formats</h3>
        ${bucketTable(s.by_color)}${bucketTable(s.by_time_class)}</article>
    </div>
    <div class="grid2">
      <article class="card"><h3>🔥 Steadiness &amp; sessions</h3>
        <p class="note"><b>What this means:</b> how you score
        after a loss, and deep into a sitting. Holding steady after
        a loss is a strength worth naming.</p>
        ${bucketTable(s.after_previous)}
        ${bucketTable(s.by_session_position)}</article>
      <article class="card"><h3>How games end</h3>
        ${bucketTable(s.by_termination)}
        <h3 style="margin-top:1rem">Time of day within each format</h3>
        ${bucketTable(s.by_daypart_time_class, { residual: true })}</article>
    </div>
    ${glossaryCard()}
    </details>
    <p class="note" style="color:var(--muted)">Patterns are
    correlations, not causes. ⚠ means based on few games — a hint,
    not a verdict. Full tables are in the CLI report.</p>`;
  $("dashboard").classList.remove("hidden");
  $("empty").classList.add("hidden");
  const key = `blunder-atlas-week:${String(summary.player || "").toLowerCase()}`;
  document.querySelectorAll("[data-week-action]").forEach((box) => {
    box.addEventListener("change", () => {
      let saved = {};
      try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch { saved = {}; }
      saved[box.dataset.weekAction] = box.checked;
      try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* private mode */ }
      const boxes = [...document.querySelectorAll("[data-week-action]")];
      $("week-progress").textContent =
        `${boxes.filter((b) => b.checked).length} of ${boxes.length} done`;
    });
  });
}

async function analyze(event) {
  event.preventDefault();
  const username = $("username").value.trim();
  const monthsRaw = $("months").value;
  const payload = {
    username,
    months: monthsRaw === "" ? null : Number(monthsRaw),
    tz: $("tz").value,
  };
  $("error").classList.add("hidden");
  $("status").innerHTML =
    `<span class="spinner" aria-hidden="true"></span>Fetching public ` +
    `archives for <strong>${esc(username)}</strong> and crunching patterns… ` +
    `first run can take a while for long histories.`;
  $("status").classList.remove("hidden");
  $("submit").disabled = true;
  try {
    const resp = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `Request failed (${resp.status}).`);
    render(data);
    $("dashboard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    $("error").innerHTML =
      `${esc(err.message)} <button type="button" id="retry">Retry</button>`;
    $("error").classList.remove("hidden");
    $("retry").addEventListener("click", analyze);
  } finally {
    $("status").classList.add("hidden");
    $("submit").disabled = false;
  }
}

$("analyze-form").addEventListener("submit", analyze);
