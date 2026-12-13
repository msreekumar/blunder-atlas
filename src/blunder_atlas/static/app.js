"use strict";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n).toLocaleString("en-US");
const pct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);
const signed = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${Number(v).toFixed(1)}`);
const flag = (b) => (b.small_sample
  ? ' <span class="small-flag" title="Small sample — treat as noise">⚠</span>' : "");
const ci = (b) => `${b.ci_low.toFixed(1)}–${b.ci_high.toFixed(1)}`;

function bucketTable(rows, { residual = false } = {}) {
  if (!rows || !rows.length) return "<p>No data.</p>";
  const head = `<tr><th>Bucket</th><th>n</th><th>W/D/L</th><th>Score</th>
    <th>95% CI</th>${residual ? "<th>Elo exp.</th><th>Residual</th>" : ""}</tr>`;
  const body = rows.map((b) => `<tr>
    <td>${esc(b.label)}${flag(b)}</td><td>${fmt(b.n)}</td>
    <td>${b.wins}/${b.draws}/${b.losses}</td><td>${pct(b.score_pct)}</td>
    <td>${ci(b)}</td>
    ${residual ? `<td>${pct(b.expected_pct)}</td>
      <td class="${b.residual_pp >= 0 ? "pos" : "neg"}">${signed(b.residual_pp)} pp</td>` : ""}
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
    aria-label="Daypart score residual versus Elo expectation">`];
  parts.push(`<line class="axis" x1="${zero}" y1="6" x2="${zero}" y2="${H - 24}"/>`);
  data.forEach((b, i) => {
    const y = 10 + i * rowH, w = Math.abs(b.residual_pp) * scale;
    const x = b.residual_pp >= 0 ? zero : zero - w;
    parts.push(`<text class="tick" x="${labelW - 8}" y="${y + 16}"
      text-anchor="end">${esc(b.label)}</text>`);
    parts.push(`<rect class="${b.residual_pp >= 0 ? "bar-pos" : "bar-neg"}"
      x="${x.toFixed(1)}" y="${y}" width="${Math.max(w, 2).toFixed(1)}"
      height="20" rx="4"><title>${esc(b.label)}: ${pct(b.score_pct)} actual
      vs ${pct(b.expected_pct)} expected, n=${fmt(b.n)}</title></rect>`);
    parts.push(`<text class="tick" x="${labelW + plotW + 8}" y="${y + 16}">
      ${signed(b.residual_pp)} pp · n=${fmt(b.n)}</text>`);
  });
  parts.push(`<text class="tick" x="${zero}" y="${H - 6}"
    text-anchor="middle">0 = exactly Elo expectation</text></svg>`);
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
    aria-label="Score percentage by hour of day">`];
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
      <title>${esc(b.label)}: ${pct(b.score_pct)} (95% CI ${ci(b)}), n=${fmt(b.n)}</title></rect>`);
    if (i % 3 === 0) {
      parts.push(`<text class="tick" x="${(x + bw / 2).toFixed(1)}" y="${H - 16}"
        text-anchor="middle">${esc(b.label.slice(0, 2))}</text>`);
    }
  });
  parts.push(`<text class="tick" x="${W / 2}" y="${H - 2}"
    text-anchor="middle">hour of day (local) · faded = small sample</text></svg>`);
  return parts.join("");
}

function openingsCard(rows) {
  const sorted = [...(rows || [])].sort((a, b) => b.score_pct - a.score_pct);
  if (!sorted.length) return "<p>No opening has enough games yet.</p>";
  const best = sorted.slice(0, 5);
  const worst = sorted.slice(-5).reverse()
    .filter((b) => !best.includes(b));
  return `<h4>Best</h4>${bucketTable(best)}
          <h4>Leaking</h4>${bucketTable(worst)}`;
}

function render(summary) {
  const s = summary.sections;
  const o = s.overall[0];
  const period = summary.months ? `last ${summary.months} months` : "all history";
  $("dashboard").innerHTML = `
    <div class="dash-head">
      <h2>${esc(summary.player)}</h2>
      <span class="meta">${fmt(summary.games)} games · ${period} ·
        times in ${esc(summary.timezone)}</span>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="label">Games</div>
        <div class="value">${fmt(summary.games)}</div>
        <div class="sub">${o.wins}W / ${o.draws}D / ${o.losses}L</div></div>
      <div class="kpi"><div class="label">Score</div>
        <div class="value">${pct(o.score_pct)}</div>
        <div class="sub">95% CI ${ci(o)} · Elo exp. ${pct(o.expected_pct)}</div></div>
      <div class="kpi"><div class="label">Vs expectation</div>
        <div class="value ${o.residual_pp >= 0 ? "pos" : "neg"}">${signed(o.residual_pp)} pp</div>
        <div class="sub">actual minus Elo-expected score</div></div>
      <div class="kpi"><div class="label">Mean accuracy</div>
        <div class="value">${summary.mean_player_accuracy ?? "—"}</div>
        <div class="sub">${summary.accuracy_games
          ? `over ${fmt(summary.accuracy_games)} games reporting it`
          : "not reported for these games"}</div></div>
    </div>
    <div class="grid2">
      <article class="card"><h3>🕐 When you play best — and worst</h3>
        <p class="note">Daypart score vs Elo expectation. Positive means
        you outplay your rating then; negative means the opposite. This
        controls for opponent strength, not for tiredness itself.</p>
        ${residualChart(s.by_daypart_vs_expected)}
        ${bucketTable(s.by_daypart_vs_expected, { residual: true })}
      </article>
      <article class="card"><h3>Score by hour of day</h3>
        <p class="note">Hover a bar for n and confidence interval.
        Late-night volume with a falling score is the classic pattern.</p>
        ${hourChart(s.by_hour)}
        ${bucketTable(s.by_weekday)}
      </article>
    </div>
    <div class="grid2">
      <article class="card"><h3>♟ Openings (20+ games)</h3>
        ${openingsCard(s.by_opening)}</article>
      <article class="card"><h3>Color &amp; time class</h3>
        ${bucketTable(s.by_color)}${bucketTable(s.by_time_class)}</article>
    </div>
    <div class="grid2">
      <article class="card"><h3>🔥 Tilt &amp; sessions</h3>
        <p class="note">Same-session only. Sessions inferred from game
        end times with a 60-minute gap rule.</p>
        ${bucketTable(s.after_previous)}
        ${bucketTable(s.by_session_position)}</article>
      <article class="card"><h3>How games end</h3>
        ${bucketTable(s.by_termination)}
        <h3 style="margin-top:1rem">Daypart within time class</h3>
        ${bucketTable(s.by_daypart_time_class, { residual: true })}</article>
    </div>
    <p class="note" style="color:var(--muted)">Correlations are not
    causes. ⚠ flags small samples. Full tables, including opponent-rating
    bands, are in the CLI report.</p>`;
  $("dashboard").classList.remove("hidden");
  $("empty").classList.add("hidden");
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
