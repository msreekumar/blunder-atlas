// Blunder Atlas — static GitHub Pages demo.
//
// Everything runs in the visitor's browser: games are fetched directly
// from the Chess.com Published-Data API (public, read-only, CORS-enabled)
// and analyzed locally. Nothing is sent to or stored by this site.
//
// The analysis functions below are a faithful port of the Python core
// (src/blunder_atlas/chesscom.py + metrics.py) and are pure/separable so
// they can be unit-tested in Node (tests/js/metrics.test.mjs) and checked
// for parity against the Python report on real data.

export const API_BASE = "https://api.chess.com/pub";
export const SMALL_SAMPLE = 30;
export const SESSION_GAP_SECONDS = 60 * 60;
const Z95 = 1.959964;
const DRAW_CODES = new Set([
  "agreed", "repetition", "stalemate", "insufficient",
  "50move", "timevsinsufficient", "draw",
]);
export const DAYPARTS = [
  "06:00-15:00", "15:00-19:00", "19:00-23:00", "23:00-02:00", "02:00-06:00",
];

/* ------------------------------------------------------------------ */
/* Rounding: mimic Python round(x, 1) (half-to-even) for parity.       */
/* ------------------------------------------------------------------ */
export function round1(value) {
  const scaled = value * 10;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let units;
  if (diff > 0.5 + 1e-9) units = floor + 1;
  else if (diff < 0.5 - 1e-9) units = floor;
  else units = floor % 2 === 0 ? floor : floor + 1; // exact half -> even
  // Avoid -0 (Python round can produce -0.0; JSON prints it as -0.0,
  // and -0 === 0 in JS comparisons, but display should read 0.0).
  return units === 0 ? 0 : units / 10;
}

/* ------------------------------------------------------------------ */
/* PGN header parsing (port of pgn.py helpers used by chesscom.py)     */
/* ------------------------------------------------------------------ */
const HEADER_RE = /^\[(\w+)\s+"(.*)"\]\s*$/;
const MOVE_NUM_RE = /(?:^|\s)(\d+)\.(?:\.\.)?\s/g;

export function parsePgnText(text) {
  const games = [];
  let headers = {};
  let moves = [];
  let inMoves = false;
  const flush = () => {
    if (Object.keys(headers).length || moves.length) {
      games.push([headers, moves.join(" ").trim()]);
    }
  };
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = HEADER_RE.exec(line);
    if (m) {
      if (inMoves) {
        flush();
        headers = {};
        moves = [];
        inMoves = false;
      }
      headers[m[1]] = m[2];
    } else if (line) {
      inMoves = true;
      moves.push(line);
    }
  }
  flush();
  return games;
}

export function moveCount(movetext) {
  let max = null;
  for (const m of String(movetext).matchAll(MOVE_NUM_RE)) {
    const n = Number(m[1]);
    if (max === null || n > max) max = n;
  }
  return max;
}

export function openingFromHeaders(headers) {
  if (headers.Opening) return headers.Opening;
  const url = headers.ECOUrl || "";
  if (url.includes("/openings/")) {
    const slug = url.split("/openings/").pop().replace(/^\/+|\/+$/g, "");
    const parts = [];
    for (const part of slug.split("-")) {
      if (/^\d+\./.test(part)) break;
      parts.push(part);
    }
    if (parts.length) return parts.join(" ");
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Normalization (port of chesscom.normalize_game)                     */
/* ------------------------------------------------------------------ */
export function normalizeGame(raw, username) {
  const white = raw.white || {};
  const black = raw.black || {};
  const target = String(username).toLowerCase();
  let color, me, opp;
  if (String(white.username || "").toLowerCase() === target) {
    color = "white"; me = white; opp = black;
  } else if (String(black.username || "").toLowerCase() === target) {
    color = "black"; me = black; opp = white;
  } else {
    return { game: null, skip: `player '${username}' not in game ${raw.url || "?"}` };
  }
  if (raw.rules != null && raw.rules !== "chess") {
    return { game: null, skip: `variant '${raw.rules}' skipped (${raw.url || "?"})` };
  }

  const myCode = String(me.result || "").toLowerCase();
  const oppCode = String(opp.result || "").toLowerCase();
  let result, termination;
  if (myCode === "win") {
    result = "W"; termination = oppCode || null;
  } else if (DRAW_CODES.has(myCode)) {
    result = "D"; termination = myCode;
  } else if (myCode) {
    result = "L"; termination = myCode;
  } else {
    return { game: null, skip: `no result code in game ${raw.url || "?"}` };
  }

  let headers = {};
  let moves = null;
  const pgnText = raw.pgn || "";
  if (pgnText) {
    const parsed = parsePgnText(pgnText);
    if (parsed.length) {
      headers = parsed[0][0];
      moves = moveCount(parsed[0][1]);
    }
  }
  const accuracies = raw.accuracies || {};
  return {
    game: {
      source: "chesscom",
      game_id: raw.url || String(raw.uuid || ""),
      end_time_ms: raw.end_time ? raw.end_time * 1000 : null,
      color,
      result,
      opponent: String(opp.username || ""),
      player_rating: me.rating ?? null,
      opponent_rating: opp.rating ?? null,
      time_class: raw.time_class ?? null,
      time_control: raw.time_control ?? null,
      opening: openingFromHeaders(headers),
      eco: headers.ECO ?? null,
      termination,
      move_count: moves,
      player_accuracy: accuracies[color] ?? null,
      opponent_accuracy: accuracies[color === "white" ? "black" : "white"] ?? null,
    },
    skip: null,
  };
}

const scoreOf = (g) => (g.result === "W" ? 1 : g.result === "D" ? 0.5 : 0);

/* ------------------------------------------------------------------ */
/* Metrics (port of metrics.py)                                        */
/* ------------------------------------------------------------------ */
export function wilsonCi(points, n, z = Z95) {
  if (n === 0) return [0, 0];
  const p = points / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const margin =
    (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - margin), Math.min(1, centre + margin)];
}

export function expectedScore(playerRating, opponentRating) {
  return 1 / (1 + 10 ** (-(playerRating - opponentRating) / 400));
}

export function bucket(label, games, smallSample = SMALL_SAMPLE) {
  const n = games.length;
  const wins = games.filter((g) => g.result === "W").length;
  const draws = games.filter((g) => g.result === "D").length;
  const points = games.reduce((sum, g) => sum + scoreOf(g), 0);
  const [lo, hi] = wilsonCi(points, n);
  const rated = games.filter(
    (g) => g.player_rating != null && g.opponent_rating != null
  );
  let expectedPct = null;
  let residualPp = null;
  if (rated.length) {
    const expected =
      rated.reduce(
        (sum, g) => sum + expectedScore(g.player_rating, g.opponent_rating), 0
      ) / rated.length;
    const actual = rated.reduce((sum, g) => sum + scoreOf(g), 0) / rated.length;
    expectedPct = round1(100 * expected);
    residualPp = round1(100 * (actual - expected));
  }
  return {
    label,
    n,
    wins,
    draws,
    losses: n - wins - draws,
    score_pct: n ? round1((100 * points) / n) : 0,
    ci_low: round1(100 * lo),
    ci_high: round1(100 * hi),
    small_sample: n < smallSample,
    expected_pct: expectedPct,
    residual_pp: residualPp,
  };
}

export function groupBy(games, keyFn, { order = null, minN = 0, smallSample = SMALL_SAMPLE } = {}) {
  const groups = new Map(); // insertion order = first occurrence, like Python dict
  for (const g of games) {
    const key = keyFn(g);
    if (key != null) {
      const label = String(key);
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(g);
    }
  }
  const labels = order ?? [...groups.keys()].sort(
    (a, b) => groups.get(b).length - groups.get(a).length
  );
  return labels
    .filter((k) => groups.has(k) && groups.get(k).length >= minN)
    .map((k) => bucket(k, groups.get(k), smallSample));
}

function sortedTimed(games) {
  return games
    .filter((g) => g.end_time_ms != null)
    .sort((a, b) => a.end_time_ms - b.end_time_ms); // V8 sort is stable
}

export function sessionPositions(games) {
  const out = [];
  let prev = null;
  let pos = 0;
  for (const g of sortedTimed(games)) {
    if (prev === null || (g.end_time_ms - prev) / 1000 > SESSION_GAP_SECONDS) {
      pos = 1;
    } else {
      pos += 1;
    }
    out.push([g, pos]);
    prev = g.end_time_ms;
  }
  return out;
}

export function ratingBand(g) {
  if (g.player_rating == null || g.opponent_rating == null) return null;
  const diff = g.opponent_rating - g.player_rating;
  if (diff <= -200) return "opp 200+ lower";
  if (diff <= -100) return "opp 100-199 lower";
  if (diff < 100) return "opp within 100";
  if (diff < 200) return "opp 100-199 higher";
  return "opp 200+ higher";
}

export function daypart(hour) {
  if (hour >= 6 && hour < 15) return "06:00-15:00";
  if (hour >= 15 && hour < 19) return "15:00-19:00";
  if (hour >= 19 && hour < 23) return "19:00-23:00";
  if (hour >= 23 || hour < 2) return "23:00-02:00";
  return "02:00-06:00";
}

const formatterCache = new Map();
function localParts(endTimeMs, tzName) {
  let fmt = formatterCache.get(tzName);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tzName,
      hour: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    formatterCache.set(tzName, fmt);
  }
  let hour = 0;
  let weekday = "";
  for (const part of fmt.formatToParts(new Date(endTimeMs))) {
    if (part.type === "hour") hour = Number(part.value) % 24;
    if (part.type === "weekday") weekday = part.value;
  }
  return { hour, weekday };
}

export function analyzeGames(games, { tzName = "America/Los_Angeles", minOpening = 20 } = {}) {
  // Validate timezone the way ZoneInfo does in Python (throws RangeError).
  new Intl.DateTimeFormat("en-US", { timeZone: tzName });
  const timed = games.filter((g) => g.end_time_ms != null);
  const local = (g) => localParts(g.end_time_ms, tzName);

  const sessions = sessionPositions(games);
  const tiltGroups = new Map();
  for (let i = 1; i < sessions.length; i++) {
    const [prevG] = sessions[i - 1];
    const [g, pos] = sessions[i];
    if (pos > 1) { // previous game in the same session only
      const label = `after a ${prevG.result}`;
      if (!tiltGroups.has(label)) tiltGroups.set(label, []);
      tiltGroups.get(label).push(g);
    }
  }

  const sections = {
    overall: [bucket("all games", games)],
    by_hour: groupBy(timed, (g) => `${String(local(g).hour).padStart(2, "0")}:00`, {
      order: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`),
    }),
    by_daypart_vs_expected: groupBy(timed, (g) => daypart(local(g).hour), {
      order: DAYPARTS,
    }),
    by_daypart_time_class: groupBy(
      timed,
      (g) => (g.time_class ? `${g.time_class} · ${daypart(local(g).hour)}` : null),
      {
        order: ["rapid", "blitz", "bullet"].flatMap((tc) =>
          DAYPARTS.map((dp) => `${tc} · ${dp}`)),
        minN: 50,
      }
    ),
    by_weekday: groupBy(timed, (g) => local(g).weekday, {
      order: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    }),
    by_color: groupBy(games, (g) => g.color, { order: ["white", "black"] }),
    by_time_class: groupBy(games, (g) => g.time_class),
    by_opening: groupBy(games, (g) => g.opening, {
      minN: minOpening,
      smallSample: minOpening,
    }),
    by_opponent_rating: groupBy(games, ratingBand, {
      order: [
        "opp 200+ lower", "opp 100-199 lower", "opp within 100",
        "opp 100-199 higher", "opp 200+ higher",
      ],
    }),
    by_termination: groupBy(games, (g) => g.termination),
    by_session_position: [
      ["game 1", (p) => p === 1],
      ["game 2", (p) => p === 2],
      ["game 3", (p) => p === 3],
      ["game 4", (p) => p === 4],
      ["game 5+", (p) => p >= 5],
    ].map(([label, pred]) =>
      bucket(label, sessions.filter(([, p]) => pred(p)).map(([g]) => g))),
    after_previous: ["after a W", "after a D", "after a L"]
      .filter((label) => tiltGroups.get(label)?.length)
      .map((label) => bucket(label, tiltGroups.get(label))),
  };

  const accuracies = games
    .map((g) => g.player_accuracy)
    .filter((a) => a != null);
  return {
    timezone: tzName,
    games: games.length,
    games_without_time: games.length - timed.length,
    min_opening_sample: minOpening,
    mean_player_accuracy: accuracies.length
      ? round1(accuracies.reduce((a, b) => a + b, 0) / accuracies.length)
      : null,
    accuracy_games: accuracies.length,
    sections,
  };
}


/* Coach-voice summary (presentation only; mirrors coach.py rules).
   Strengths are earned from data with samples cited — never generic. */
export function coachSummary(summary) {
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
  const openings = (s.by_opening || []).filter((r) => r.n >= 50);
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
    const worst = dayparts.reduce((a, b) => (b.residual_pp < a.residual_pp ? b : a));
    if (worst.residual_pp <= -1 && bestDay) {
      focus = { title: `One focus: protect your ${worst.label} window`,
        evidence: `In that window you score about ${Math.abs(worst.residual_pp).toFixed(0)} fewer points per 100 games than the ratings predicted (based on ${worst.n.toLocaleString("en-US")} games), while ${bestDay.label} is your best chess. Same player, different hour.`,
        action: "Put your rated games in your strong window where you can, and give the weak window a hard stop. Small rule, real points." };
      actions.push(focus.action);
    }
  }
  if (!focus && openings.length) {
    const worst = (s.by_opening || []).filter((r) => r.n >= 30)
      .reduce((a, b) => (a && a.score_pct < b.score_pct ? a : b), null);
    if (worst && worst.score_pct < 45) {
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

export const GLOSSARY = [
  ["Points scored", "Win = 1 point, draw = ½. 51.6 means 51.6 points per 100 games. Technical name: score %."],
  ["Better/worse than expected", "Points per 100 games above or below what the two ratings predicted. +9.3 means about 9 extra points per 100 games. Technical name: Elo residual (pp)."],
  ["Likely range", "The range your true level most plausibly sits in, given how many games we saw. More games, narrower range. Technical name: 95% confidence interval."],
  ["Based on X games", "How much evidence sits behind a number. ⚠ means based on few games — a hint, not a verdict. Technical name: sample size (n)."],
  ["Average move quality", "How much the engine thinks you give away on a typical move (100 = one pawn). Lower is better; rough guide only, and it depends on time control. Technical name: ACPL."],
  ["Blunder / mistake", "A blunder drops your winning chances by 20+ points, a mistake by 10+. One move, one moment — a trainable pattern."],
];

/* ------------------------------------------------------------------ */
/* Fetching (serial, one month at a time — Chess.com API courtesy)     */
/* ------------------------------------------------------------------ */
export class DemoError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code; // "unknown-user" | "no-games" | "rate-limited" | "network" | "upstream"
  }
}

async function getJson(url, fetchImpl) {
  let resp;
  try {
    resp = await fetchImpl(url, { headers: { Accept: "application/json" } });
  } catch {
    throw new DemoError(
      "network",
      "Could not reach the Chess.com API from your browser. This can " +
      "happen if the network blocks it or Chess.com changes its " +
      "cross-origin (CORS) policy. Check your connection and retry; " +
      "the local app (blunder-atlas serve) does not depend on CORS."
    );
  }
  if (resp.status === 404) return null;
  if (resp.status === 429) {
    throw new DemoError(
      "rate-limited",
      "Chess.com rate-limited the requests (429). Wait a minute and retry."
    );
  }
  if (!resp.ok) {
    throw new DemoError(
      "upstream",
      `Chess.com API request failed (${resp.status}). Try again shortly.`
    );
  }
  return resp.json();
}

export async function fetchUserGames(
  username,
  months = 12,
  { onProgress = () => {}, fetchImpl = (...args) => fetch(...args) } = {}
) {
  const user = String(username).trim().toLowerCase();
  onProgress({ phase: "archives", current: 0, total: 0, label: "Finding monthly archives…" });
  const archivesPayload = await getJson(
    `${API_BASE}/player/${encodeURIComponent(user)}/games/archives`, fetchImpl
  );
  if (archivesPayload === null) {
    throw new DemoError("unknown-user", `No Chess.com player named '${username}' found.`);
  }
  let archives = archivesPayload.archives || [];
  if (months != null) archives = archives.slice(-months);
  if (!archives.length) {
    throw new DemoError("no-games", `No finished games found for '${username}' in that period.`);
  }

  const games = [];
  const skipped = [];
  for (let i = 0; i < archives.length; i++) {
    const url = archives[i];
    const [year, month] = url.replace(/\/$/, "").split("/").slice(-2);
    onProgress({
      phase: "month",
      current: i + 1,
      total: archives.length,
      label: `Fetching month ${i + 1} of ${archives.length} (${year}-${month})…`,
    });
    const payload = await getJson(url, fetchImpl); // serial, never parallel
    for (const raw of payload?.games || []) {
      const { game, skip } = normalizeGame(raw, username);
      if (game) games.push(game);
      else if (skip) skipped.push(`${year}-${month}: ${skip}`);
    }
  }

  // Dedupe identical source+id (overlapping imports), like the CLI.
  const seen = new Set();
  const unique = [];
  for (const g of games) {
    const key = `${g.source}\0${g.game_id}`;
    if (g.game_id && seen.has(key)) continue;
    seen.add(key);
    unique.push(g);
  }
  unique.sort((a, b) => (a.end_time_ms ?? -Infinity) - (b.end_time_ms ?? -Infinity));
  if (!unique.length) {
    throw new DemoError("no-games", `No finished games found for '${username}' in that period.`);
  }
  return { games: unique, skipped };
}

/* ------------------------------------------------------------------ */
/* Browser UI (skipped under Node)                                     */
/* ------------------------------------------------------------------ */
if (typeof document !== "undefined") {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const pct = (v) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);
  const signed = (v) => (v == null ? "—" : `${v > 0 ? "+" : ""}${Number(v).toFixed(1)}`);
  const flag = (b) => (b.small_sample
    ? ' <span class="small-flag" title="Based on few games — treat as a hint">⚠</span>' : "");
  const ci = (b) => `${b.ci_low.toFixed(1)}–${b.ci_high.toFixed(1)}`;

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
    const worst = sorted.slice(-5).reverse().filter((b) => !best.includes(b));
    return `<h4>Openings that suit you</h4>${bucketTable(best)}
            <h4>Openings to repair</h4>${bucketTable(worst)}`;
  }


  function coachCard(summary) {
    const c = coachSummary(summary);
    const strengths = c.strengths.length
      ? `<h3 class="strengths-h">What's already working</h3><ul>` +
        c.strengths.map((x) => `<li><b>${esc(x.title)}.</b> ${esc(x.evidence)}</li>`).join("") + "</ul>"
      : "";
    const focus = c.focus
      ? `<h3 class="focus-h">${esc(c.focus.title)}</h3><p>${esc(c.focus.evidence)}</p><p>${esc(c.focus.action)}</p>`
      : "";
    const actions = c.weekly_actions.length
      ? `<h3>This week</h3><ul>` + c.weekly_actions.map((a) => `<li>${esc(a)}</li>`).join("") + "</ul>"
      : "";
    return `<article class="card coach"><h3>💬 From your coach</h3>
      <p>${esc(c.headline)}</p>${strengths}${focus}${actions}
      <p class="accountability">${esc(c.accountability)}</p></article>`;
  }

  function glossaryCard() {
    return `<article class="card glossary"><h3>How to read these numbers</h3>
      <p class="note">Plain words first; the technical name is there if you want it.</p><dl>` +
      GLOSSARY.map(([term, def]) => `<dt><b>${esc(term)}</b></dt><dd>${esc(def)}</dd>`).join("") +
      "</dl></article>";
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
          ${bucketTable(s.by_color)}${bucketTable(s.by_time_class)}
          <h3 style="margin-top:1rem">Stronger and weaker opponents</h3>
          ${bucketTable(s.by_opponent_rating)}</article>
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
      <p class="note" style="color:var(--muted)">Patterns are
      correlations, not causes. ⚠ means based on few games — a hint,
      not a verdict.</p>`;
    $("dashboard").classList.remove("hidden");
    $("empty").classList.add("hidden");
  }

  const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,24}$/;

  async function analyze(event) {
    event.preventDefault();
    const username = $("username").value.trim();
    const monthsRaw = $("months").value;
    const months = monthsRaw === "" ? null : Number(monthsRaw);
    const tz = $("tz").value === "__local"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : $("tz").value;
    $("error").classList.add("hidden");
    if (!USERNAME_RE.test(username)) {
      $("error").textContent =
        "Enter a valid Chess.com username (3–25 letters, digits, underscores or hyphens).";
      $("error").classList.remove("hidden");
      return;
    }
    const status = $("status");
    const bar = $("progress-bar");
    const label = $("progress-label");
    status.classList.remove("hidden");
    bar.style.width = "4%";
    label.textContent = `Fetching public archives for ${username}…`;
    $("submit").disabled = true;
    try {
      const { games, skipped } = await fetchUserGames(username, months, {
        onProgress: ({ current, total, label: text }) => {
          label.textContent = text;
          bar.style.width = total ? `${Math.round((current / total) * 100)}%` : "4%";
        },
      });
      label.textContent = `Analyzing ${fmt(games.length)} games…`;
      bar.style.width = "100%";
      // Let the progress paint before the (fast) synchronous analysis.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const summary = analyzeGames(games, { tzName: tz });
      summary.player = username;
      summary.months = months;
      summary.skipped_count = skipped.length;
      render(summary);
      $("dashboard").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      $("error").innerHTML =
        `${esc(err.message || "Something went wrong.")} ` +
        `<button type="button" id="retry">Retry</button>`;
      $("error").classList.remove("hidden");
      $("retry").addEventListener("click", analyze);
    } finally {
      status.classList.add("hidden");
      $("submit").disabled = false;
    }
  }

  $("analyze-form").addEventListener("submit", analyze);
}
