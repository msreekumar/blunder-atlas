// Blunder Atlas — static GitHub Pages demo.
//
// Everything runs in the visitor's browser: games are fetched directly
// from the Chess.com Published-Data API or the Lichess public API
// (both public, read-only, CORS-enabled) and analyzed locally.
// Nothing is sent to or stored by this site. Lichess games that were
// computer-analyzed there also carry per-move engine evals, which the
// demo turns into a labelled engine snapshot (v0.10).
//
// The analysis functions below are a faithful port of the Python core
// (src/blunder_atlas/chesscom.py + metrics.py) and are pure/separable so
// they can be unit-tested in Node (tests/js/metrics.test.mjs) and checked
// for parity against the Python report on real data.

export const API_BASE = "https://api.chess.com/pub";
export const LICHESS_API_BASE = "https://lichess.org/api";
export const MAX_LICHESS_GAMES = 5000;
export const SOURCES = {
  chesscom: { id: "chesscom", label: "Chess.com" },
  lichess: { id: "lichess", label: "Lichess" },
};
export function normalizeSource(source) {
  return source === "lichess" ? "lichess" : "chesscom";
}
export function sourceLabel(source) {
  return SOURCES[normalizeSource(source)].label;
}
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
      pgn: pgnText || null,
      player_accuracy: accuracies[color] ?? null,
      opponent_accuracy: accuracies[color === "white" ? "black" : "white"] ?? null,
    },
    skip: null,
  };
}


/* ------------------------------------------------------------------ */
/* Lichess normalization (v0.10; mirrors lichess.py, with termination */
/* mapped into the Chess.com vocabulary the coach/archetype read:     */
/* mate -> checkmated, resign -> resigned, timeout -> timeout).      */
/* ------------------------------------------------------------------ */
const LICHESS_SPEED_TO_TIME_CLASS = {
  ultraBullet: "bullet", bullet: "bullet", blitz: "blitz",
  rapid: "rapid", classical: "classical", correspondence: "daily",
};
const LICHESS_TERMINATION = {
  mate: "checkmated", resign: "resigned", timeout: "timeout",
  outoftime: "timeout", draw: "agreed", stalemate: "stalemate",
  insufficientMaterialClaim: "insufficient", cheat: "abandoned",
  noStart: "abandoned", unknownFinish: "abandoned", variantEnd: "agreed",
};
const LICHESS_DRAW_STATUSES = new Set(
  ["draw", "stalemate", "insufficientMaterialClaim"]);

function lichessPlayerName(side) {
  const user = side?.user || {};
  return String(user.name || user.id || "");
}

export function normalizeLichessGame(raw, username) {
  const players = raw?.players || {};
  const white = players.white || {}, black = players.black || {};
  const target = String(username).toLowerCase();
  let color, me, opp;
  if (lichessPlayerName(white).toLowerCase() === target) {
    color = "white"; me = white; opp = black;
  } else if (lichessPlayerName(black).toLowerCase() === target) {
    color = "black"; me = black; opp = white;
  } else {
    return { game: null,
      skip: `player '${username}' not in game ${raw?.id || "?"}` };
  }
  const variant = raw.variant || "standard";
  if (variant !== "standard") {
    return { game: null, skip: `variant '${variant}' skipped (${raw.id || "?"})` };
  }
  const status = String(raw.status || "");
  let result;
  if (raw.winner === color) result = "W";
  else if (raw.winner === "white" || raw.winner === "black") result = "L";
  else if (LICHESS_DRAW_STATUSES.has(status) || status) result = "D";
  else return { game: null,
    skip: `no result in game ${raw.id || "?"} (status '${status}')` };
  const clock = raw.clock || {};
  const opening = raw.opening || {};
  const movesText = String(raw.moves || "");
  const plies = movesText ? movesText.split(/\s+/).filter(Boolean).length : 0;
  const myAnalysis = me.analysis || {};
  const oppAnalysis = opp.analysis || {};
  return {
    game: {
      source: "lichess",
      game_id: raw.id ? `https://lichess.org/${raw.id}` : "",
      end_time_ms: raw.lastMoveAt || raw.createdAt || null,
      color,
      result,
      opponent: lichessPlayerName(opp),
      player_rating: me.rating ?? null,
      opponent_rating: opp.rating ?? null,
      time_class: LICHESS_SPEED_TO_TIME_CLASS[raw.speed] || raw.speed || null,
      time_control: clock.initial != null
        ? `${clock.initial}+${clock.increment || 0}` : null,
      opening: opening.name || null,
      eco: opening.eco || null,
      termination: LICHESS_TERMINATION[status] || status.toLowerCase() || null,
      move_count: plies ? Math.ceil(plies / 2) : null,
      pgn: raw.pgn || (movesText || null),
      player_accuracy: myAnalysis.accuracy ?? null,
      opponent_accuracy: oppAnalysis.accuracy ?? null,
      // Lichess computer-analysis payload, when the game was analyzed
      // there. Per-move evals are centipawns from White's perspective
      // (or {mate: n}); the summary counts are Lichess's own.
      lichess_evals: Array.isArray(raw.analysis) && raw.analysis.length
        ? raw.analysis : null,
      lichess_counts: myAnalysis.acpl != null ? {
        acpl: myAnalysis.acpl,
        inaccuracy: myAnalysis.inaccuracy ?? null,
        mistake: myAnalysis.mistake ?? null,
        blunder: myAnalysis.blunder ?? null,
        accuracy: myAnalysis.accuracy ?? null,
      } : null,
    },
    skip: null,
  };
}

export function parseLichessNdjson(text, username) {
  const games = [];
  const skipped = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let raw;
    try { raw = JSON.parse(trimmed); }
    catch { skipped.push("unparseable NDJSON line skipped"); continue; }
    const { game, skip } = normalizeLichessGame(raw, username);
    if (game) games.push(game);
    else if (skip) skipped.push(skip);
  }
  return { games, skipped };
}

/* Engine snapshot from Lichess-analyzed games. Win% uses the Lichess
   formula (same as engine.py); a blunder drops win% by 20+, a mistake
   10+, an inaccuracy 5+. Evals are after each ply, White's view; the
   position before ply 0 is taken as level (0cp), so first-move losses
   are approximate. Phase is by move number only on this page (the
   local engine splits by material) and is labelled as such. */
export function lichessWinPct(entry) {
  if (!entry) return null;
  if (entry.mate != null) return entry.mate > 0 ? 100 : 0;
  const cp = entry.eval ?? 0;
  if (cp >= 10000) return 100;
  if (cp <= -10000) return 0;
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}
function lichessCpCapped(entry) {
  if (!entry) return 0;
  if (entry.mate != null) return entry.mate > 0 ? 1000 : -1000;
  return Math.max(-1000, Math.min(1000, entry.eval ?? 0));
}

export function lichessEngineSummary(games, { minGames = 20 } = {}) {
  const all = games || [];
  const analyzed = all.filter((g) => g.lichess_evals?.length);
  if (analyzed.length < minGames) return null;
  let moves = 0, cpLoss = 0, blunders = 0, mistakes = 0, inaccuracies = 0;
  const phases = {
    opening: { moves: 0, blunders: 0, mistakes: 0, cpLoss: 0 },
    middlegame: { moves: 0, blunders: 0, mistakes: 0, cpLoss: 0 },
    endgame: { moves: 0, blunders: 0, mistakes: 0, cpLoss: 0 },
  };
  for (const g of analyzed) {
    const evals = g.lichess_evals;
    const playerPly = g.color === "white" ? 0 : 1;
    for (let ply = playerPly; ply < evals.length; ply += 2) {
      const before = ply === 0 ? { eval: 0 } : evals[ply - 1];
      const after = evals[ply];
      if (!before || !after) continue;
      const sign = g.color === "white" ? 1 : -1;
      const winBefore = sign > 0 ? lichessWinPct(before)
        : 100 - lichessWinPct(before);
      const winAfter = sign > 0 ? lichessWinPct(after)
        : 100 - lichessWinPct(after);
      const loss = Math.max(0, winBefore - winAfter);
      const cp = Math.max(0,
        sign * (lichessCpCapped(before) - lichessCpCapped(after)));
      const moveNumber = Math.floor(ply / 2) + 1;
      const phase = moveNumber <= 10 ? phases.opening
        : moveNumber >= 35 ? phases.endgame : phases.middlegame;
      moves += 1; cpLoss += cp; phase.moves += 1; phase.cpLoss += cp;
      if (loss >= 20) { blunders += 1; phase.blunders += 1; }
      else if (loss >= 10) { mistakes += 1; phase.mistakes += 1; }
      else if (loss >= 5) inaccuracies += 1;
    }
  }
  if (!moves) return null;
  const per100 = (n, d) => d ? round1((100 * n) / d) : null;
  const phaseOut = {};
  for (const [name, ph] of Object.entries(phases)) {
    phaseOut[name] = {
      moves: ph.moves,
      blunders_per_100: per100(ph.blunders, ph.moves),
      mistakes_per_100: per100(ph.mistakes, ph.moves),
      acpl: ph.moves ? round1(ph.cpLoss / ph.moves) : null,
    };
  }
  const counted = analyzed.filter((g) => g.lichess_counts?.acpl != null);
  return {
    source: "lichess-analysis",
    analyzed_games: analyzed.length,
    total_games: all.length,
    coverage_pct: round1((100 * analyzed.length) / all.length),
    player_moves: moves,
    acpl: round1(cpLoss / moves),
    blunders, mistakes, inaccuracies,
    blunders_per_100: per100(blunders, moves),
    mistakes_per_100: per100(mistakes, moves),
    phases: phaseOut,
    lichess_reported: counted.length ? {
      games: counted.length,
      mean_acpl: round1(counted.reduce(
        (s, g) => s + g.lichess_counts.acpl, 0) / counted.length),
      blunders: counted.reduce(
        (s, g) => s + (g.lichess_counts.blunder || 0), 0),
      mistakes: counted.reduce(
        (s, g) => s + (g.lichess_counts.mistake || 0), 0),
    } : null,
    label: `Engine snapshot from Lichess-analyzed games ` +
      `(${analyzed.length.toLocaleString("en-US")} of ` +
      `${all.length.toLocaleString("en-US")} games had computer ` +
      `analysis on Lichess)`,
  };
}

const scoreOf = (g) => (g.result === "W" ? 1 : g.result === "D" ? 0.5 : 0);

/* Placeholder opening names from source APIs (Chess.com literally
   returns "Undefined") are not openings: never name them in coach
   text, repairs, archetype signals or tables (v0.13 audit fix). */
export function isPlaceholderOpening(name) {
  return !name || /^(undefined|unknown|none|null|n\/?a|other|misc(ellaneous)?|unclassified)\b/i
    .test(String(name).trim());
}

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
    by_opening: groupBy(games, (g) => isPlaceholderOpening(g.opening) ? null : g.opening, {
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
/* Impact-ranked focus candidates (v0.13). Impact = excess deficit
   vs the player's own overall residual (pp) x games / 100, i.e.
   points left on the table relative to their own baseline — so a
   category that merely mirrors a rating-pool effect does not win.
   Category weights discount confound-prone slices (colour/format
   pools). Termination/clock candidates use documented proxies.
   Minimum impact + excess gates keep elite scorers from noise. */
export function focusCandidates(summary, engine = null) {
  const s = summary?.sections || {};
  const overall = (s.overall || [])[0] || {};
  const base = overall.residual_pp ?? 0;
  const fmtN = (n) => Number(n).toLocaleString("en-US");
  const out = [];
  const add = (c) => { if (c.impact >= 3) out.push(c); };
  const slice = (category, row, weight, minExcess, title, action, noun) => {
    if (!row || row.residual_pp == null) return;
    const excess = round1(base - row.residual_pp);
    if (excess < minExcess) return;
    const impact = round1(excess * row.n / 100 * weight);
    add({ category, key: row.label, label: row.label, impact,
      n: row.n, excess_pp: excess, residual_pp: row.residual_pp,
      score_pct: row.score_pct, title, action,
      evidence: `${noun} you score ${row.score_pct.toFixed(1)} points per 100 games, about ${Math.abs(row.residual_pp).toFixed(0)} ${row.residual_pp < 0 ? "fewer" : "extra"} than ratings predicted and ${excess.toFixed(1)} points per 100 below your own overall level, based on ${fmtN(row.n)} games. That is roughly ${impact.toFixed(1)} points left on the table in this slice — the biggest measured leak we can name.` });
  };
  const dayparts = (s.by_daypart_vs_expected || []).filter((r) => r.n >= 100);
  const bestDay = dayparts.filter((r) => r.residual_pp != null)
    .reduce((a, b) => (!a || b.residual_pp > a.residual_pp ? b : a), null);
  for (const row of dayparts) {
    slice("daypart", row, 1, 1.5,
      `One focus: protect your ${row.label} window`,
      "Put your rated games in your strong window where you can, and give the weak window a hard stop. Small rule, real points.",
      `In your ${row.label} window`);
  }
  for (const row of (s.by_opening || []).filter(
      (r) => r.n >= 30 && !isPlaceholderOpening(r.label))) {
    slice("opening", row, 1, 4,
      `One focus: repair ${row.label}`,
      "Look at your last five losses in it. Find the first position you didn't understand. Repair that one idea.",
      `In the ${row.label}`);
  }
  for (const row of (s.by_color || []).filter((r) => r.n >= 200)) {
    const colour = row.label === "white" ? "White" : "Black";
    slice("color", row, 0.5, 2,
      `One focus: your ${colour} repertoire`,
      `Rehearse one reliable ${colour} setup and its first middlegame plan; colour gaps usually mean one side has a plan and the other improvises.`,
      `As ${colour}`);
  }
  for (const row of (s.by_time_class || []).filter((r) => r.n >= 100)) {
    slice("time_class", row, 0.35, 3,
      `One focus: your ${row.label} chess`,
      `Slow the ${row.label} down one notch: pre-move check every move, and stop the session after two losses. Format leaks are usually clock habits, not knowledge.`,
      `In ${row.label}`);
  }
  const afterLoss = (s.after_previous || []).find((r) => r.label === "after a L");
  if (afterLoss && afterLoss.n >= 100 && overall.score_pct != null) {
    const deficit = round1(overall.score_pct - afterLoss.score_pct);
    if (deficit >= 4) {
      add({ category: "tilt", key: "after a L", label: "after a loss",
        impact: round1(deficit * afterLoss.n / 100), n: afterLoss.n,
        excess_pp: deficit, score_pct: afterLoss.score_pct,
        title: "One focus: the game after a loss",
        action: "Two-loss stop rule, and a fixed reset routine between games. Protect the next game, not the last one.",
        evidence: `After a loss you score ${afterLoss.score_pct.toFixed(1)} points per 100 games vs ${overall.score_pct.toFixed(1)} overall, based on ${fmtN(afterLoss.n)} games — about ${round1(deficit * afterLoss.n / 100).toFixed(1)} points left on the table in post-loss games.` });
    }
  }
  const term = Object.fromEntries((s.by_termination || []).map((r) => [r.label, r]));
  const losses = overall.losses || 0;
  const mate = term.checkmated;
  if (mate && losses >= 50) {
    const share = round1(100 * mate.losses / losses);
    if (share >= 50) {
      // Proxy: 2% of excess mate losses (over a 45% baseline) as
      // recoverable points — deliberately conservative.
      const impact = round1(Math.max(0, share - 45) / 100 * losses * 0.02);
      add({ category: "king_safety", key: "checkmated", label: "checkmate losses",
        impact, n: losses, excess_pp: round1(share - 45),
        score_pct: null, mate_loss_share: share,
        title: "One focus: king safety before adventure",
        action: "Castle early, give the king luft, and run the back-rank check before grabbing material. Make them earn the mate.",
        evidence: `${share.toFixed(0)}% of your losses end in checkmate (${fmtN(mate.losses)} of ${fmtN(losses)} losses, based on ${fmtN(overall.n)} games). Opponents rarely have to settle for resignation against you — king safety is where the points are.` });
    }
  }
  const timeout = term.timeout;
  if (timeout && losses >= 50) {
    const share = round1(100 * timeout.losses / losses);
    if (share >= 25) {
      const impact = round1(Math.max(0, share - 15) / 100 * losses * 0.05);
      add({ category: "clock", key: "timeout", label: "timeout losses",
        impact, n: losses, excess_pp: round1(share - 15),
        score_pct: null, timeout_loss_share: share,
        title: "One focus: the clock",
        action: "Bank time in the opening, decide faster in equal positions, and never let a winning position flag.",
        evidence: `${share.toFixed(0)}% of your losses are on time (${fmtN(timeout.losses)} of ${fmtN(losses)} losses, based on ${fmtN(overall.n)} games) — points the position had already earned.` });
    }
  }
  const conv = engine?.conversion, save = engine?.save;
  if (conv?.games >= 30 && conv.score_pct != null && conv.score_pct < 65) {
    add({ category: "conversion", key: "conversion", label: "closing out",
      impact: round1((70 - conv.score_pct) * conv.games / 100),
      n: conv.games, excess_pp: round1(70 - conv.score_pct),
      score_pct: conv.score_pct,
      title: "One focus: close out winning positions",
      action: "When clearly ahead, simplify and squeeze: trade pieces, kill counterplay, make the win boring.",
      evidence: `From clearly winning positions you score ${conv.score_pct.toFixed(1)} points per 100 games, based on ${fmtN(conv.games)} engine-checked games.` });
  }
  if (save?.games >= 30 && save.score_pct != null && save.score_pct < 25) {
    add({ category: "save", key: "save", label: "fighting back",
      impact: round1((30 - save.score_pct) * save.games / 100),
      n: save.games, excess_pp: round1(30 - save.score_pct),
      score_pct: save.score_pct,
      title: "One focus: stay resourceful when worse",
      action: "When worse, keep pieces on, create threats, and make them solve problems to the end.",
      evidence: `From clearly losing positions you score ${save.score_pct.toFixed(1)} points per 100 games, based on ${fmtN(save.games)} engine-checked games.` });
  }
  out.sort((a, b) => b.impact - a.impact);
  return out;
}

export function coachSummary(summary, engine = null) {
  const s = summary.sections;
  const overall = s.overall[0];
  const ranked = []; // [rank, strength]
  const push = (rank, title, evidence) => ranked.push([rank, { title, evidence }]);
  if (overall && overall.residual_pp != null && overall.residual_pp >= 1 && overall.n >= 100) {
    push(overall.residual_pp, "You outscore your rating",
      `${overall.score_pct.toFixed(1)} points per 100 games — about ${Math.abs(overall.residual_pp).toFixed(0)} extra points per 100 than the ratings predicted, based on ${overall.n.toLocaleString("en-US")} games.`);
  }
  // Accuracy / absolute level: elite-appropriate strength (v0.13).
  const acc = summary.mean_player_accuracy, accN = summary.accuracy_games || 0;
  if (acc != null && accN >= 50 && acc >= 80) {
    push((acc - 75) / 2,
      acc >= 85 ? "Your move quality is elite" : "Your move quality is a strength",
      `Average accuracy ${acc.toFixed(1)} across ${accN.toLocaleString("en-US")} games reporting it — clean, economical chess most players at any level would take.`);
  }
  const dayparts = (s.by_daypart_vs_expected || []).filter((r) => r.n >= 100 && r.residual_pp != null);
  const bestDay = dayparts.length ? dayparts.reduce((a, b) => (b.residual_pp > a.residual_pp ? b : a)) : null;
  if (bestDay && (bestDay.residual_pp >= 3 ||
      (bestDay.score_pct >= 85 && bestDay.residual_pp >= 1.5))) {
    push(bestDay.residual_pp, `Your ${bestDay.label} chess is genuinely strong`,
      `${bestDay.score_pct.toFixed(1)} points per 100 games in that window — about ${Math.abs(bestDay.residual_pp).toFixed(0)} extra points per 100 than the ratings predicted, based on ${bestDay.n.toLocaleString("en-US")} games.`);
  }
  const openings = (s.by_opening || []).filter(
    (r) => r.n >= 50 && !isPlaceholderOpening(r.label));
  if (openings.length) {
    const best = openings.reduce((a, b) => (b.score_pct > a.score_pct ? b : a));
    if (best.score_pct >= 55 || (best.residual_pp ?? 0) >= 5) {
      push((best.score_pct - 50) / 2, `${best.label} suits you`,
        `${best.score_pct.toFixed(1)} points per 100 games with it, based on ${best.n.toLocaleString("en-US")} games. Keep trusting it.`);
    }
  }
  for (const row of (s.by_color || []).filter((r) => r.n >= 200)) {
    if ((row.residual_pp ?? 0) >= 3) {
      const colour = row.label === "white" ? "White" : "Black";
      push(row.residual_pp / 2, `Your ${colour} chess outscores expectation`,
        `${row.score_pct.toFixed(1)} points per 100 games as ${colour}, about ${row.residual_pp.toFixed(0)} extra per 100 than ratings predicted, based on ${row.n.toLocaleString("en-US")} games.`);
    }
  }
  const afterLoss = (s.after_previous || []).find((r) => r.label === "after a L");
  if (overall && afterLoss && afterLoss.n >= 100 && afterLoss.score_pct >= overall.score_pct - 1) {
    push(2, "Losses don't tilt you",
      `After a loss you still score ${afterLoss.score_pct.toFixed(1)} points per 100 games (based on ${afterLoss.n.toLocaleString("en-US")} games), right at your overall ${overall.score_pct.toFixed(1)}. That steadiness is a real asset.`);
  }
  ranked.sort((a, b) => b[0] - a[0]);
  const strengths = ranked.slice(0, 4).map(([, x]) => x);

  const candidates = focusCandidates(summary, engine);
  let focus = null;
  const actions = [];
  if (candidates.length) {
    const top = candidates[0];
    const runner = candidates.find((c) => c.category !== top.category) || null;
    focus = { ...top,
      runnerUp: runner ? { category: runner.category, key: runner.key,
        label: runner.label, title: runner.title,
        impact: runner.impact } : null };
    if (runner) {
      focus.evidence += ` Runner-up leak: ${runner.label} (about ${runner.impact.toFixed(1)} points at stake) — we fix the biggest first.`;
    }
    actions.push(focus.action);
  }
  if (bestDay && bestDay.residual_pp >= 3) {
    actions.push(`Play more of your rated chess in your ${bestDay.label} window — it's where your best chess already lives (based on ${bestDay.n.toLocaleString("en-US")} games).`);
  }
  return {
    headline: strengths.length ? "Here's what I see — the good stuff first."
                               : "Here's what I see in your games so far.",
    strengths,
    focus,
    focus_candidates: candidates.slice(0, 5),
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
/* Coach-first presentation helpers (v0.7). Presentation only: these  */
/* read the same summary/games the metrics produced; no numbers are  */
/* recomputed differently. Opening repair grouping reuses bucket().  */
/* ------------------------------------------------------------------ */
const OPENING_ADVICE = [
  [/caro/i, "In the Caro-Kann the repair is usually one pawn break, not a new repertoire: check whether you are meeting …c5 or …e5 prepared, and whether your light-squared bishop gets a plan before the centre opens."],
  [/slav|semi-slav/i, "In Slav structures, name your pawn-break plan before move 10 — …c5 or …e5 as Black, e4 or c5 as White — and check your queen's bishop is not the piece left without a job."],
  [/london/i, "In the London, the usual leak is drifting after the setup: pick your plan against …c5 (hold d4, or take and play for e4) and rehearse that one decision."],
  [/englund/i, "Against the Englund, slow down for the first five moves: develop, return the pawn if it buys safety, and do not chase material while your king is in the centre."],
  [/sicilian/i, "In Sicilian positions, check the race honestly: whose attack lands first, and is your king safe before you start yours? Repair the first position where that answer surprised you."],
  [/french/i, "In French structures, give your bad bishop a future early — trade it, reroute it, or open its diagonal — and know your pawn break (…c5 or …f6, or e5/f5 as White)."],
  [/king'?s indian|indian game|kings indian/i, "In King's Indian structures, the centre decides everything: know whether you are playing …e5/…f5 or …c5, and do not let the pawn chain lock with your pieces on the wrong side."],
  [/queen'?s gambit|queens gambit/i, "In Queen's Gambit structures, check your minority-attack or central-break plan and whether your queen's bishop gets developed before the position closes."],
  [/ruy lopez|spanish/i, "In Ruy Lopez structures, repair one middlegame plan — the d4 break timing or the queenside expansion — rather than memorising more moves."],
  [/italian|giuoco/i, "In Italian Game positions, watch the c3/d4 break: prepare it fully or do not play it, and keep f7 and your own f2 in the pre-move scan."],
];
export function openingAdvice(name, color = null) {
  const hit = OPENING_ADVICE.find(([re]) => re.test(String(name || "")));
  const base = hit ? hit[1]
    : "Repair one idea, not a repertoire: find the first position in your recent losses where you did not have a plan, and learn what the plan was.";
  const side = color ? ` Most of these games were as ${color}, so rehearse it from that side of the board.` : "";
  return base + side +
    " Review your last five losses in this line and find the first position you didn't understand — repair that one idea.";
}

const TERMINATION_PLAIN = {
  checkmated: "checkmate", resigned: "resignation", timeout: "running out of time",
  abandoned: "abandoned games", agreed: "agreed draws", repetition: "repetition",
  stalemate: "stalemate", insufficient: "insufficient material",
  "50move": "the fifty-move rule", timevsinsufficient: "time vs insufficient material",
};

/* Specific opening repair (v0.10, friend feedback: family advice was
   too generic). Mine the player's own games in the opening for a
   recurring decision point: a move they choose that scores badly
   next to an alternative they also play, or an opponent move they
   keep meeting badly. Sample-gated; returns null when data is thin
   and the caller falls back to the family-level advice. Scores are
   correlations from their own games, labelled with sample sizes. */
export function formatMoveSequence(sans, uptoPly = sans.length) {
  const parts = [];
  for (let ply = 0; ply < Math.min(uptoPly, sans.length); ply++) {
    if (ply % 2 === 0) parts.push(`${ply / 2 + 1}.${sans[ply]}`);
    else parts.push(sans[ply]);
  }
  return parts.join(" ");
}
export function moveLabel(san, ply) {
  const n = Math.floor(ply / 2) + 1;
  return ply % 2 === 0 ? `${n}.${san}` : `${n}...${san}`;
}

export function specificOpeningRepair(games, {
  maxPly = 16, minNode = 20, minChoice = 10, minAlt = 8, minGap = 15,
} = {}) {
  const scored = (gs) => gs.length
    ? round1((100 * gs.reduce((s, g) => s + scoreOf(g), 0)) / gs.length)
    : null;
  // nodes: prefixKey -> {prefix, ply, choices: Map choice -> games[]}
  const playerNodes = new Map();
  const opponentNodes = new Map();
  for (const g of games || []) {
    if (!g.pgn) continue;
    const sans = extractSanMoves(g.pgn);
    if (sans.length < 4) continue;
    const playerPly = g.color === "white" ? 0 : 1;
    for (let ply = 2; ply < Math.min(sans.length, maxPly); ply++) {
      const prefix = sans.slice(0, ply);
      const key = `${g.color}|${prefix.join(" ")}`;
      const nodes = ply % 2 === playerPly ? playerNodes : opponentNodes;
      if (!nodes.has(key)) {
        nodes.set(key, { prefix, ply, choices: new Map() });
      }
      const node = nodes.get(key);
      if (!node.choices.has(sans[ply])) node.choices.set(sans[ply], []);
      node.choices.get(sans[ply]).push(g);
    }
  }
  let best = null;
  for (const node of playerNodes.values()) {
    const total = [...node.choices.values()]
      .reduce((s, gs) => s + gs.length, 0);
    if (total < minNode || node.choices.size < 2) continue;
    const ranked = [...node.choices.entries()]
      .map(([choice, gs]) => ({ choice, games: gs.length,
                                 points: scored(gs) }))
      .filter((c) => c.games >= minAlt)
      .sort((a, b) => a.points - b.points);
    if (ranked.length < 2) continue;
    const worst = ranked[0];
    const alt = ranked[ranked.length - 1];
    if (worst.games < minChoice) continue;
    const gap = round1(alt.points - worst.points);
    if (gap < minGap || worst.points >= 55) continue;
    const strength = gap * Math.sqrt(Math.min(worst.games, alt.games));
    if (!best || strength > best.strength) {
      best = { kind: "your-move", strength, node, worst, alt, gap };
    }
  }
  if (best) {
    const { node, worst, alt } = best;
    const prefixText = formatMoveSequence(node.prefix);
    const worstLabel = moveLabel(worst.choice, node.ply);
    const altLabel = moveLabel(alt.choice, node.ply);
    const caution = Math.min(worst.games, alt.games) < 20
      ? " Samples are still small, so treat it as a lead to test, not a verdict."
      : "";
    return {
      kind: "your-move",
      prefix: prefixText,
      choice: worstLabel, choice_games: worst.games,
      choice_points: worst.points,
      alternative: altLabel, alternative_games: alt.games,
      alternative_points: alt.points,
      text: `After ${prefixText}, your ${worstLabel} scores ` +
        `${worst.points.toFixed(1)} points per 100 games (based on ` +
        `${worst.games} games), while your ${altLabel} scores ` +
        `${alt.points.toFixed(1)} (based on ${alt.games} games). ` +
        `Prepare ${altLabel} as your default here — same opening, ` +
        `better branch.${caution}`,
    };
  }
  // Fallback: an opponent move the player keeps meeting badly.
  let bestOpp = null;
  for (const node of opponentNodes.values()) {
    const total = [...node.choices.values()]
      .reduce((s, gs) => s + gs.length, 0);
    if (total < minNode || node.choices.size < 2) continue;
    for (const [choice, gs] of node.choices) {
      if (gs.length < minChoice) continue;
      const rest = [...node.choices.entries()]
        .filter(([c]) => c !== choice).flatMap(([, restGs]) => restGs);
      if (rest.length < minAlt) continue;
      const points = scored(gs);
      const restPoints = scored(rest);
      const gap = round1(restPoints - points);
      if (gap < minGap || points >= 50) continue;
      const strength = gap * Math.sqrt(Math.min(gs.length, rest.length));
      if (!bestOpp || strength > bestOpp.strength) {
        bestOpp = { strength, node, choice, games: gs.length, points,
                    restGames: rest.length, restPoints };
      }
    }
  }
  if (bestOpp) {
    const prefixText = formatMoveSequence(bestOpp.node.prefix);
    const label = moveLabel(bestOpp.choice, bestOpp.node.ply);
    return {
      kind: "opponent-move",
      prefix: prefixText,
      choice: label, choice_games: bestOpp.games,
      choice_points: bestOpp.points,
      alternative: null, alternative_games: bestOpp.restGames,
      alternative_points: bestOpp.restPoints,
      text: `After ${prefixText}, when they play ${label} you score ` +
        `${bestOpp.points.toFixed(1)} points per 100 games (based on ` +
        `${bestOpp.games} games), vs ${bestOpp.restPoints.toFixed(1)} ` +
        `against everything else there (based on ${bestOpp.restGames} ` +
        `games). Prepare one concrete answer to ${label} before your ` +
        `next session — that is the branch that is costing you.`,
    };
  }
  return null;
}

export function openingRepairs(games, { minGames = 30, limit = 3 } = {}) {
  const groups = new Map();
  const overallResidual = bucket("all", games || []).residual_pp ?? 0;
  for (const g of games || []) {
    if (!g.opening || isPlaceholderOpening(g.opening)) continue;
    if (!groups.has(g.opening)) groups.set(g.opening, []);
    groups.get(g.opening).push(g);
  }
  return [...groups.entries()]
    .filter(([, gs]) => gs.length >= minGames)
    .map(([name, gs]) => {
      const b = bucket(name, gs, minGames);
      const whites = gs.filter((g) => g.color === "white").length;
      const color = whites >= gs.length * 0.65 ? "White"
        : whites <= gs.length * 0.35 ? "Black" : "both colours";
      const losses = gs.filter((g) => g.result === "L");
      const endCounts = new Map();
      for (const g of losses) {
        const key = TERMINATION_PLAIN[String(g.termination || "").toLowerCase()] || "other endings";
        endCounts.set(key, (endCounts.get(key) || 0) + 1);
      }
      const endings = [...endCounts.entries()].sort((a, b) => b[1] - a[1])
        .slice(0, 2).map(([how, n]) => ({ how, n }));
      const sampleGames = [...losses]
        .sort((a, b) => (b.end_time_ms ?? 0) - (a.end_time_ms ?? 0))
        .filter((g) => /^https?:\/\//.test(String(g.game_id || "")))
        .slice(0, 3).map((g) => g.game_id);
      const specific = specificOpeningRepair(gs);
      const excessDeficit = b.residual_pp == null ? null
        : round1(overallResidual - b.residual_pp);
      return {
        name, games: b.n, wins: b.wins, draws: b.draws, losses: b.losses,
        specific,
        pointsPer100: b.score_pct, likelyRange: [b.ci_low, b.ci_high],
        expectedPer100: b.expected_pct, residualPp: b.residual_pp,
        excessDeficit,
        belowStandard: b.score_pct >= 50,
        impact: round1(b.n * Math.max(50 - b.score_pct,
          excessDeficit ?? 0) / 100),
        color, endings, sampleGames,
        advice: openingAdvice(name, color === "both colours" ? null : color),
        whatIsHappening:
          `${b.score_pct.toFixed(1)} points per 100 games, based on ${b.n} games` +
          ` (${b.wins}W/${b.draws}D/${b.losses}L), mostly as ${color}.` +
          (b.residual_pp != null && b.residual_pp <= -5
            ? ` That is about ${Math.abs(b.residual_pp).toFixed(0)} points per 100 below what the ratings predicted (${(b.expected_pct ?? 0).toFixed(1)} expected) — below your own standard, even if the raw score looks fine.`
            : "") +
          (endings.length
            ? ` Losses most often end by ${endings.map((e) => `${e.how} (${e.n})`).join(" and ")}.`
            : ""),
      };
    })
    .filter((r) => r.pointsPer100 < 50 ||
      (r.residualPp != null && r.residualPp <= -5 &&
       (r.excessDeficit ?? 0) >= 4))
    .sort((a, b) => b.impact - a.impact)
    .slice(0, limit);
}

export function weeklyActions(summary, repairs = [], principles = null) {
  const s = summary.sections || {};
  const overall = (s.overall || [])[0] || {};
  const actions = [];
  const dayparts = (s.by_daypart_vs_expected || [])
    .filter((r) => r.n >= 100 && r.residual_pp != null);
  if (dayparts.length) {
    const best = dayparts.reduce((a, b) => (b.residual_pp > a.residual_pp ? b : a));
    const worst = dayparts.reduce((a, b) => (b.residual_pp < a.residual_pp ? b : a));
    if (worst.residual_pp <= -1 && worst.label !== best.label) {
      actions.push({ id: "session-window",
        text: `Hard stop in your ${worst.label} window this week; put rated games in ${best.label} where you can.`,
        why: `That window costs about ${Math.abs(worst.residual_pp).toFixed(0)} points per 100 games vs expectation, based on ${worst.n.toLocaleString("en-US")} games.` });
    } else if (best.residual_pp >= 3) {
      actions.push({ id: "session-window",
        text: `Schedule two rated sessions in your ${best.label} window.`,
        why: `Your best chess already lives there: about ${Math.abs(best.residual_pp).toFixed(0)} extra points per 100 games, based on ${best.n.toLocaleString("en-US")} games.` });
    }
  }
  if (repairs.length) {
    actions.push({ id: "opening-repair",
      text: repairs[0].specific
        ? `One opening repair: ${repairs[0].name}. ${repairs[0].specific.text}`
        : `One opening repair: ${repairs[0].name}. Review the last five losses and repair the first position you didn't understand.`,
      why: repairs[0].whatIsHappening });
  }
  actions.push({ id: "starter-drills",
    text: "Two rounds of the starter drill pack below (8 positions each): before every move, ask what is en prise and what forks exist after my move.",
    why: "Hanging pieces and forks are the most trainable leaks for almost every club player; the pre-move check is the habit that stops them." });
  const afterLoss = (s.after_previous || []).find((r) => r.label === "after a L");
  if (afterLoss && afterLoss.n >= 100 && overall.score_pct != null &&
      afterLoss.score_pct <= overall.score_pct - 5) {
    actions.push({ id: "steadiness",
      text: "Two-loss stop rule: two rated losses in a sitting ends rated play for that sitting.",
      why: `After a loss you score ${afterLoss.score_pct.toFixed(1)} points per 100 games vs ${overall.score_pct.toFixed(1)} overall, based on ${afterLoss.n.toLocaleString("en-US")} games.` });
  } else if (afterLoss && afterLoss.n >= 100) {
    actions.push({ id: "steadiness",
      text: "Keep your reset routine after losses — it is working. Note what you do between games and protect it.",
      why: `After a loss you still score ${afterLoss.score_pct.toFixed(1)} points per 100 games, based on ${afterLoss.n.toLocaleString("en-US")} games.` });
  }
  const principle = principles?.primary || selectPrinciples(summary).primary;
  if (principle) {
    actions.push({ id: "principle",
      text: `Train your principle — ${principle.name}: ask “${principle.question}” before every move in training games.`,
      why: principle.why });
  }
  actions.push({ id: "pre-move-check",
    text: "In every training game this week, say the check out loud before moving: en prise? forks? king safe?",
    why: "One habit, checked every move, beats ten new ideas checked never." });
  return actions.slice(0, 5);
}

export function accountabilityPlan(summary, repairs = [], now = new Date()) {
  const retest = new Date(now.getTime() + 28 * 24 * 60 * 60 * 1000);
  const dateText = retest.toISOString().slice(0, 10);
  let target;
  if (repairs.length) {
    const r = repairs[0];
    const goal = r.pointsPer100 < 50
      ? Math.min(50, Math.round((r.pointsPer100 + 5) * 10) / 10)
      : Math.round((r.pointsPer100 + 5) * 10) / 10;
    target = `First target: ${r.name} from ${r.pointsPer100.toFixed(1)} toward ${goal.toFixed(1)} points per 100 games (based on ${r.games} games so far).`;
  } else {
    const overall = (summary.sections?.overall || [])[0];
    target = overall
      ? `First target: hold or lift your ${overall.score_pct.toFixed(1)} points per 100 games while the new habits bed in.`
      : "First target: bank a baseline, then we measure the next one against it.";
  }
  const targetDetail = repairs.length ? {
    name: repairs[0].name, from: repairs[0].pointsPer100,
    goal: repairs[0].pointsPer100 < 50
      ? Math.min(50, Math.round((repairs[0].pointsPer100 + 5) * 10) / 10)
      : Math.round((repairs[0].pointsPer100 + 5) * 10) / 10,
  } : null;
  return { retestDate: dateText, target, targetDetail,
    text: `We re-test on ${dateText} — about four weeks. Come back, re-run your username, and we compare the same measures on fresh games. ${target}` };
}

/* Starter drills: generic composed defensive positions (not any
   player's games). Every FEN and accepted move was verified legal
   with python-chess during development; accepted lists include the
   safe alternatives, not only the single best move. */
export const STARTER_DRILLS = [
  { id: "hanging-bishop-black", motif: "hanging piece", fen: "6k1/5ppp/8/2b5/3P4/8/5PPP/6K1 b - - 0 1",
    prompt: "Black to move. The pawn on d4 attacks your bishop. Save it — or take the pawn.",
    accepted: [["Bxd4","c5d4"],["Bb4","c5b4"],["Bb6","c5b6"],["Ba7","c5a7"],["Bd6","c5d6"],["Be7","c5e7"],["Bf8","c5f8"],["Ba3","c5a3"]],
    explanation: "Bxd4 wins the pawn that was attacking you. Any safe bishop retreat also works — the habit is noticing the attack before it lands." },
  { id: "hanging-rook", motif: "hanging piece", fen: "6k1/5ppp/8/8/8/8/1b3PPP/R5K1 w - - 0 1",
    prompt: "White to move. The bishop on b2 attacks your rook. Move the rook somewhere safe.",
    accepted: [["Rb1","a1b1"],["Ra4","a1a4"],["Ra5","a1a5"],["Ra6","a1a6"],["Ra7","a1a7"],["Ra8+","a1a8"]],
    explanation: "The rook cannot capture the bishop — it is diagonal. Rb1 steps aside; Ra4–Ra8+ also keep the rook. En prise check first, every move." },
  { id: "fork-queen-rook-black", motif: "fork", fen: "1r1q2k1/1p1p1ppp/2N5/8/8/8/5PPP/6K1 b - - 0 1",
    prompt: "Black to move. The knight on c6 forks your queen and rook. Remove the knight.",
    accepted: [["bxc6","b7c6"],["dxc6","d7c6"]],
    explanation: "Either pawn captures the forking knight. When a knight lands near your king, list every square it attacks before you move." },
  { id: "fork-threat-queen-king", motif: "fork", fen: "6k1/5ppp/8/4n3/7Q/8/5P1P/6K1 w - - 0 1",
    prompt: "White to move. Black threatens …Nf3+, forking your king and queen. Stop the fork.",
    accepted: [["Qh3","h4h3"],["Qg3","h4g3"],["Qg4","h4g4"],["Qf4","h4f4"],["Qe7","h4e7"],["Qd8+","h4d8"],["Qh5","h4h5"],["Qh6","h4h6"],["Qh7","h4h7"],["f4","f2f4"]],
    explanation: "Qh3, Qg3, Qg4 or Qf4 cover f3; moving the queen away or f4 hitting the knight also works. See the fork one move before it happens." },
  { id: "hanging-queen-rook", motif: "hanging piece", fen: "3r2k1/5ppp/8/8/8/8/5PPP/3Q2K1 w - - 0 1",
    prompt: "White to move. The rook attacks your queen down the d-file. Save her — with interest.",
    accepted: [["Qxd8+","d1d8"]],
    explanation: "Qxd8+ takes the attacker. When a piece is attacked, first ask: can I capture the attacker?" },
  { id: "hanging-knight", motif: "hanging piece", fen: "6k1/5ppp/8/8/4p3/3N4/5PPP/6K1 w - - 0 1",
    prompt: "White to move. The pawn on e4 attacks your knight. Move it somewhere safe.",
    accepted: [["Ne5","d3e5"],["Nf4","d3f4"],["Nb4","d3b4"],["Nc5","d3c5"],["Nb2","d3b2"],["Nc1","d3c1"],["Ne1","d3e1"]],
    explanation: "Any safe knight retreat works. Pawns attack diagonally — scan pawn attacks on your pieces every move." },
  { id: "fork-rook", motif: "fork", fen: "6k1/5ppp/8/8/8/4n3/3P1P1P/5RK1 w - - 0 1",
    prompt: "White to move. The knight on e3 attacks your rook. Remove it.",
    accepted: [["fxe3","f2e3"],["dxe3","d2e3"]],
    explanation: "Either pawn captures the knight. A knight deep in your camp is a fork waiting to happen — challenge it at once." },
  { id: "fork-queen", motif: "fork", fen: "6k1/5ppp/8/8/8/5n2/3Q2PP/7K w - - 0 1",
    prompt: "White to move. The knight on f3 attacks your queen. Remove the knight.",
    accepted: [["gxf3","g2f3"]],
    explanation: "gxf3 captures the forking knight with the pawn that was guarding it. Check who defends the square the knight landed on." },
];

/* Drill order by principle/focus (v0.13): same verified starter
   positions, sequenced so the first reps train the player's named
   leak (king-safety players meet queen/king forks first, etc.). */
export function orderStarterDrills(principleId = null, focusCategory = null) {
  const byId = Object.fromEntries(STARTER_DRILLS.map((d) => [d.id, d]));
  const orders = {
    king_safety_first: ["fork-threat-queen-king", "hanging-queen-rook",
      "fork-queen", "fork-rook"],
    opponent_threat_check: ["fork-queen-rook-black", "fork-threat-queen-king",
      "fork-rook", "fork-queen"],
    candidate_moves: ["hanging-knight", "hanging-bishop-black",
      "hanging-rook", "hanging-queen-rook"],
    improve_worst_piece: ["hanging-knight", "hanging-bishop-black",
      "fork-rook", "hanging-rook"],
    prophylaxis: ["fork-threat-queen-king", "fork-queen-rook-black",
      "hanging-rook", "fork-queen"],
    simplify_when_ahead: ["hanging-queen-rook", "hanging-rook",
      "fork-queen", "hanging-bishop-black"],
    fight_back: ["fork-rook", "fork-queen", "hanging-knight",
      "fork-threat-queen-king"],
    forward_pressure: ["fork-queen", "hanging-queen-rook",
      "fork-rook", "hanging-knight"],
  };
  let lead = orders[principleId] || [];
  if (!lead.length && focusCategory === "king_safety") {
    lead = orders.king_safety_first;
  }
  const seen = new Set(lead);
  return [...lead.map((id) => byId[id]).filter(Boolean),
          ...STARTER_DRILLS.filter((d) => !seen.has(d.id))];
}

export function normalizeDrillGuess(guess) {
  return String(guess || "").trim().replace(/\s+/g, "")
    .replace(/0-0-0/g, "O-O-O").replace(/0-0/g, "O-O")
    .replace(/[+#?!]+$/g, "").toLowerCase();
}
export function checkDrillAnswer(drill, guess) {
  const g = normalizeDrillGuess(guess);
  if (!g) return false;
  return drill.accepted.some(([san, uci]) =>
    normalizeDrillGuess(san) === g || normalizeDrillGuess(uci) === g);
}
export function boardSquares(fen) {
  const [placement, turn] = String(fen).split(" ");
  const rows = placement.split("/").map((row) => {
    const squares = [];
    for (const ch of row) {
      if (/\d/.test(ch)) squares.push(...Array(Number(ch)).fill(null));
      else squares.push(ch);
    }
    return squares;
  });
  return { rows, turn: turn || "w" };
}



/* ------------------------------------------------------------------ */
/* Thinking principles on the demo (v0.8). Same paraphrased habits   */
/* and attribution as Python principles.py, but the demo has no      */
/* engine/motif data, so selection adapts honestly to Layer-0        */
/* signals only: mate losses, steadiness after losses, weak/strong   */
/* windows, leaking openings, colour gap. The basis is stated; the   */
/* local app selects from the deeper engine/motif diagnosis.         */
/* ------------------------------------------------------------------ */
export const PRINCIPLES_ATTRIBUTION =
  "Thinking habits inspired by GM Igor Smirnov's thinking-system " +
  "approach, paraphrased in our own words and chosen from your " +
  "numbers — not course material. On this page the choice uses " +
  "your game patterns only; the local app also uses engine and " +
  "tactic-motif diagnosis.";
export const PRINCIPLES = [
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

export function selectPrinciples(summary) {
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
  const leaking = (s.by_opening || []).filter((r) => r.n >= 30 &&
      !isPlaceholderOpening(r.label) &&
      (r.score_pct < 45 || (r.residual_pp ?? 0) <= -8))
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

/* ------------------------------------------------------------------ */
/* Fun piece-personality stats (v0.8), computed from fetched PGNs.   */
/* A lightweight exact board tracker: SAN is resolved against        */
/* pseudo-legal moves filtered by king safety, so castling, en       */
/* passant, promotions and disambiguation are handled. Games that    */
/* do not resolve are skipped and counted, never guessed. Mirrors    */
/* src/blunder_atlas/funstats.py definitions; parity-tested.         */
/* ------------------------------------------------------------------ */
const FUN_PIECE_NAMES = { p: "pawn", n: "knight", b: "bishop",
                          r: "rook", q: "queen", k: "king" };
const FUN_GLYPHS = { pawn: "♟", knight: "♞", bishop: "♝",
                     rook: "♜", queen: "♛", king: "♚" };

export function extractSanMoves(pgn) {
  let text = String(pgn || "");
  // Drop headers, comments, variations, NAGs, results, move numbers.
  text = text.replace(/^\[.*\]$/gm, " ");
  text = text.replace(/\{[^}]*\}/g, " ").replace(/;.*$/gm, " ");
  let depth = 0, cleaned = "";
  for (const ch of text) {
    if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0) cleaned += ch;
  }
  return cleaned.split(/\s+/)
    .map((tok) => tok.replace(/^\d+\.(\.\.)?/, "").replace(/\$\d+$/, ""))
    .filter((tok) => tok && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(tok) &&
                     !/^\d+\.(\.\.)?$/.test(tok));
}

function initialFunBoard() {
  const back = ["r", "n", "b", "q", "k", "b", "n", "r"];
  const board = Array(64).fill(null);
  let id = 0;
  for (let f = 0; f < 8; f++) {
    board[f] = { type: back[f], color: "w", id: id++, born: back[f] };
    board[8 + f] = { type: "p", color: "w", id: id++, born: "p" };
    board[48 + f] = { type: "p", color: "b", id: id++, born: "p" };
    board[56 + f] = { type: back[f], color: "b", id: id++, born: back[f] };
  }
  return board;
}
const funFile = (sq) => sq % 8;
const funRank = (sq) => Math.floor(sq / 8);
const funSq = (file, rank) => rank * 8 + file;
const funOn = (file, rank) => file >= 0 && file < 8 && rank >= 0 && rank < 8;

function funAttacksSquare(board, from, target) {
  const piece = board[from];
  if (!piece || from === target) return false;
  const df = funFile(target) - funFile(from);
  const dr = funRank(target) - funRank(from);
  const adf = Math.abs(df), adr = Math.abs(dr);
  if (piece.type === "p") {
    const dir = piece.color === "w" ? 1 : -1;
    return dr === dir && adf === 1;
  }
  if (piece.type === "n") return (adf === 1 && adr === 2) || (adf === 2 && adr === 1);
  if (piece.type === "k") return adf <= 1 && adr <= 1;
  const straight = df === 0 || dr === 0;
  const diagonal = adf === adr;
  if (piece.type === "b" && !diagonal) return false;
  if (piece.type === "r" && !straight) return false;
  if (piece.type === "q" && !straight && !diagonal) return false;
  const stepF = Math.sign(df), stepR = Math.sign(dr);
  let f = funFile(from) + stepF, r = funRank(from) + stepR;
  while (funSq(f, r) !== target) {
    if (board[funSq(f, r)]) return false;
    f += stepF; r += stepR;
  }
  return true;
}
function funIsAttacked(board, square, byColor) {
  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (piece && piece.color === byColor &&
        funAttacksSquare(board, from, square)) return true;
  }
  return false;
}
function funApply(board, move) {
  const next = board.slice();
  const piece = next[move.from];
  next[move.from] = null;
  if (move.enPassant) {
    next[funSq(funFile(move.to), funRank(move.from))] = null;
  }
  next[move.to] = move.promotion
    ? { ...piece, type: move.promotion } : piece;
  if (move.castle) {
    const rank = piece.color === "w" ? 0 : 7;
    const rookFrom = funSq(move.castle === "K" ? 7 : 0, rank);
    const rookTo = funSq(move.castle === "K" ? 5 : 3, rank);
    next[rookTo] = next[rookFrom];
    next[rookFrom] = null;
  }
  return next;
}
function funCanMove(board, from, to, epSquare) {
  const piece = board[from];
  const target = board[to];
  if (target && target.color === piece.color) return null;
  const df = funFile(to) - funFile(from);
  const dr = funRank(to) - funRank(from);
  const adf = Math.abs(df), adr = Math.abs(dr);
  let capture = Boolean(target);
  if (piece.type === "p") {
    const dir = piece.color === "w" ? 1 : -1;
    const startRank = piece.color === "w" ? 1 : 6;
    if (df === 0 && dr === dir && !target) return { capture: false };
    if (df === 0 && dr === 2 * dir && funRank(from) === startRank &&
        !target && !board[funSq(funFile(from), funRank(from) + dir)]) {
      return { capture: false, double: true };
    }
    if (adf === 1 && dr === dir && (target || to === epSquare)) {
      return { capture: true, enPassant: !target };
    }
    return null;
  }
  if (piece.type === "n") {
    return (adf === 1 && adr === 2) || (adf === 2 && adr === 1)
      ? { capture } : null;
  }
  if (piece.type === "k") return adf <= 1 && adr <= 1 ? { capture } : null;
  return funAttacksSquare(board, from, to) ? { capture } : null;
}
function funResolveSan(board, san, turn, epSquare) {
  const clean = String(san).replace(/[+#?!]+$/g, "");
  if (clean === "O-O" || clean === "O-O-O" || clean === "0-0" || clean === "0-0-0") {
    const kingside = clean === "O-O" || clean === "0-0";
    const rank = turn === "w" ? 0 : 7;
    const from = funSq(4, rank), to = funSq(kingside ? 6 : 2, rank);
    const king = board[from];
    const rook = board[funSq(kingside ? 7 : 0, rank)];
    if (!king || king.type !== "k" || king.color !== turn ||
        !rook || rook.type !== "r" || rook.color !== turn) return null;
    const between = kingside ? [5, 6] : [1, 2, 3];
    if (between.some((f) => board[funSq(f, rank)])) return null;
    const enemy = turn === "w" ? "b" : "w";
    const kingPath = kingside ? [4, 5, 6] : [4, 3, 2];
    if (kingPath.some((f) => funIsAttacked(board, funSq(f, rank), enemy))) {
      return null;
    }
    return { from, to, castle: kingside ? "K" : "Q", capture: false };
  }
  const m = /^([KQRBN])?([a-h])?([1-8])?(x)?([a-h])([1-8])(?:=([QRBN]))?$/
    .exec(clean);
  if (!m) return null;
  const [, letter, disFile, disRank, captureMark, destFile, destRank, promo] = m;
  const type = letter ? letter.toLowerCase() : "p";
  const to = funSq(destFile.charCodeAt(0) - 97, Number(destRank) - 1);
  const candidates = [];
  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (!piece || piece.color !== turn || piece.type !== type) continue;
    if (disFile && funFile(from) !== disFile.charCodeAt(0) - 97) continue;
    if (disRank && funRank(from) !== Number(disRank) - 1) continue;
    const can = funCanMove(board, from, to, epSquare);
    if (!can) continue;
    if (Boolean(captureMark) !== can.capture) continue;
    const lastRank = turn === "w" ? 7 : 0;
    if (type === "p" && funRank(to) === lastRank) {
      if (!promo) continue;
    } else if (promo) continue;
    const move = { from, to, capture: can.capture,
                   enPassant: Boolean(can.enPassant),
                   double: Boolean(can.double),
                   promotion: promo ? promo.toLowerCase() : null };
    const next = funApply(board, move);
    const kingSq = next.findIndex((p) => p && p.type === "k" && p.color === turn);
    if (kingSq < 0 || funIsAttacked(next, kingSq, turn === "w" ? "b" : "w")) {
      continue;
    }
    candidates.push(move);
  }
  return candidates.length === 1 ? candidates[0] : null;
}

/* v0.11 piece-stats deepening — mirrors funstats.py definitions:
   threats/saves (bodyguard ranking), given-away-undefended share,
   light vs dark bishop, trade sequences + Smirnov-inspired tip.
   Threatened = attacked and (undefended, cheapest attacker worth
   less than the piece, or attackers outnumber defenders); outcomes
   moved away / defended-or-threat-removed / captured next move /
   ignored and survived. A trade is a run of consecutive captures
   landing on the same square, length 2+. */
const FUN_VALUES = { pawn: 1, knight: 3, bishop: 3, rook: 5,
                     queen: 9, king: 0 };
const FUN_THREAT_PIECES = ["knight", "bishop", "rook", "queen"];
const round2 = (v) => v == null ? null : Math.round(v * 100) / 100;
const funSquareColour = (sq) =>
  (funFile(sq) + funRank(sq)) % 2 === 0 ? "dark" : "light";
function funAttackers(board, square, color) {
  const out = [];
  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (piece && piece.color === color &&
        funAttacksSquare(board, from, square)) out.push(piece);
  }
  return out;
}
function funBishopMobility(board, square) {
  let n = 0;
  for (let target = 0; target < 64; target++) {
    if (funAttacksSquare(board, square, target)) n += 1;
  }
  return n;
}
function funMaterialBalance(board, player) {
  let total = 0;
  for (const piece of board) {
    if (!piece) continue;
    const value = FUN_VALUES[FUN_PIECE_NAMES[piece.type]];
    total += piece.color === player ? value : -value;
  }
  return total;
}
const emptyThreatRow = () => ({ threats: 0, moved_away: 0,
  defended: 0, captured_next: 0, ignored_survived: 0 });
const emptyBishopRow = () => ({ moves: 0, captures_by: 0,
  given_away: 0, mates_by: 0, threats: 0, active_saves: 0,
  captured_next: 0, original_survived: 0 });

export function mergeFunTrades(totals, captures) {
  for (const event of captures) {
    if (!event.by_player && event.captured === "bishop") {
      totals.bishop_captures_total += 1;
      if (event.capturer === "knight" || event.capturer === "pawn") {
        totals.bishop_captured_by_knight_pawn += 1;
        if (event.bishop_active) {
          totals.active_bishop_captured_by_knight_pawn += 1;
        }
      }
    }
  }
  const sequences = [];
  for (const event of captures) {
    const last = sequences[sequences.length - 1];
    if (last && event.ply === last[last.length - 1].ply + 1 &&
        event.square === last[last.length - 1].square) {
      last.push(event);
    } else sequences.push([event]);
  }
  for (const sequence of sequences) {
    if (sequence.length < 2) continue;
    const capturedValue = sequence.filter((e) => e.by_player)
      .reduce((sum, e) => sum + FUN_VALUES[e.captured], 0);
    const lostValue = sequence.filter((e) => !e.by_player)
      .reduce((sum, e) => sum + FUN_VALUES[e.captured], 0);
    const net = capturedValue - lostValue;
    totals.trades += 1;
    totals.material_captured += capturedValue;
    totals.material_lost += lostValue;
    totals.net_material += net;
    if (net > 0) totals.sequences_won += 1;
    else if (net < 0) totals.sequences_lost += 1;
    else totals.sequences_level += 1;
    const first = sequence[0];
    if (first.by_player) {
      totals.initiated_by_player += 1;
      const state = first.material_before > 0 ? "ahead"
        : first.material_before < 0 ? "behind" : "level";
      totals.by_state[state].trades += 1;
      totals.by_state[state].net_material += net;
    } else totals.initiated_by_opponent += 1;
  }
}

export function pieceCoachingTip(trades) {
  const count = trades?.trades || 0;
  if (count < 20) return null;
  const net = trades.net_material;
  const avg = trades.avg_net_per_trade != null
    ? trades.avg_net_per_trade : round2(net / count);
  const bishopShare = trades.bishop_captured_by_knight_pawn_pct;
  const bishopCount = trades.bishop_captured_by_knight_pawn || 0;
  const fmtN = (x) => Number(x).toLocaleString("en-US");
  const signed = (x) => `${x >= 0 ? "+" : ""}${x.toFixed(2)}`;
  const base = `Across ${fmtN(count)} trades (recapture chains on one square) you captured ${fmtN(trades.material_captured)} points of material and lost ${fmtN(trades.material_lost)}`;
  const attribution = "Thinking habit inspired by GM Igor Smirnov's approach, paraphrased in our own words.";
  if (avg <= -0.2 || (net < 0 && bishopShare != null &&
      bishopShare >= 40 && bishopCount >= 20)) {
    let detail = `${base} — a net of ${net} points (${signed(avg)} per trade).`;
    if (bishopShare != null && bishopCount) {
      detail += ` Your bishop was taken by a knight or pawn ${fmtN(bishopCount)} times (${Math.round(bishopShare)}% of bishop captures).`;
    }
    detail += ` Before your next trade, ask what you are being paid: a better piece, a weakness, a tempo — if the answer is nothing, keep the piece. ${attribution}`;
    return { id: "trade_paid",
             headline: "If you trade, make sure you are paid",
             detail, based_on_trades: count };
  }
  if (avg >= 0.2) {
    return { id: "trade_paid_well",
      headline: "You make them pay for trades",
      detail: `${base} — a net of ${net >= 0 ? "+" : ""}${net} points (${signed(avg)} per trade). That is the Smirnov-inspired habit working: when you trade, you are being paid. Keep asking the question before each one. ${attribution}`,
      based_on_trades: count };
  }
  return { id: "trade_even",
    headline: "Your trades are roughly even",
    detail: `${base} — a net of ${net >= 0 ? "+" : ""}${net} points (${signed(avg)} per trade), close to break-even. The next level is asking, before each trade, what you are being paid beyond the material: a weakness, a tempo, their best piece gone. ${attribution}`,
    based_on_trades: count };
}

export function computeFunStats(games) {
  const moved = {}, capturesBy = {}, givenAway = {}, matesBy = {},
        protectedCounts = {}, promotionsTo = {}, givenUndefended = {};
  const threats = Object.fromEntries(
    FUN_THREAT_PIECES.map((n) => [n, emptyThreatRow()]));
  const bishops = { light: emptyBishopRow(), dark: emptyBishopRow() };
  const bishopPair = { intact_at_move20: 0,
    games_reached_move20: 0, intact_at_end: 0 };
  const tradeTotals = { trades: 0, initiated_by_player: 0,
    initiated_by_opponent: 0, material_captured: 0,
    material_lost: 0, net_material: 0, sequences_won: 0,
    sequences_lost: 0, sequences_level: 0,
    bishop_captured_by_knight_pawn: 0,
    active_bishop_captured_by_knight_pawn: 0,
    bishop_captures_total: 0,
    by_state: { ahead: { trades: 0, net_material: 0 },
                level: { trades: 0, net_material: 0 },
                behind: { trades: 0, net_material: 0 } } };
  let parsed = 0, skipped = 0, promotionGames = 0;
  const queenFirst = [], kingMovesInWins = [], firstCaptures = [];
  let queenOutBy10 = 0, queenSurvived = 0, kingMaxDistance = 0;
  let playerFirstCapture = 0;
  for (const game of games || []) {
    if (!game.pgn) { skipped += 1; continue; }
    const sans = extractSanMoves(game.pgn);
    if (!sans.length) { skipped += 1; continue; }
    let board = initialFunBoard();
    const player = game.color === "white" ? "w" : "b";
    const opponent = player === "w" ? "b" : "w";
    const queenHome = player === "w" ? funSq(3, 0) : funSq(3, 7);
    const kingHome = player === "w" ? funSq(4, 0) : funSq(4, 7);
    const queenId = board[queenHome]?.id;
    const bishopHomes = player === "w"
      ? [funSq(2, 0), funSq(5, 0)] : [funSq(2, 7), funSq(5, 7)];
    const originalBishops = {};
    for (const sq of bishopHomes) {
      if (board[sq]) originalBishops[funSquareColour(sq)] = board[sq].id;
    }
    let epSquare = null, legal = true, queenFirstMove = null;
    let kingMoves = 0, gamePromotions = 0, firstCapture = null;
    // Per-game tallies merge only if the whole game resolves, so a
    // skipped game never half-counts (mirrors the Python rule).
    const local = { moved: {}, capturesBy: {}, givenAway: {},
      givenUndefended: {}, matesBy: {}, protectedCounts: {},
      promotionsTo: {},
      threats: Object.fromEntries(
        FUN_THREAT_PIECES.map((n) => [n, emptyThreatRow()])),
      bishops: { light: emptyBishopRow(), dark: emptyBishopRow() },
      kingMaxDistance: 0, bishopPairAtMove20: null, captures: [] };
    const lbump = (obj, key) => { obj[key] = (obj[key] || 0) + 1; };
    let pendingThreats = [];
    for (let ply = 0; ply < sans.length; ply++) {
      const turn = ply % 2 === 0 ? "w" : "b";
      const move = funResolveSan(board, sans[ply], turn, epSquare);
      if (!move) { legal = false; break; }
      const piece = board[move.from];
      const pieceName = FUN_PIECE_NAMES[piece.type];
      const captureSquare = move.enPassant
        ? funSq(funFile(move.to), funRank(move.from)) : move.to;
      const captured = board[captureSquare] && move.capture
        ? board[captureSquare] : null;
      const fullmove = Math.floor(ply / 2) + 1;
      if (turn === player) {
        const turnThreats = [];
        for (let sq = 0; sq < 64; sq++) {
          const own = board[sq];
          if (!own || own.color !== player ||
              own.type === "k" || own.type === "p") continue;
          const attackers = funAttackers(board, sq, opponent);
          if (!attackers.length) continue;
          const defenders = funAttackers(board, sq, player);
          if (defenders.length) {
            lbump(local.protectedCounts, FUN_PIECE_NAMES[own.type]);
          }
          const ownName = FUN_PIECE_NAMES[own.type];
          const cheapest = Math.min(...attackers.map(
            (a) => FUN_VALUES[FUN_PIECE_NAMES[a.type]]));
          if (!defenders.length ||
              cheapest < FUN_VALUES[ownName] ||
              attackers.length > defenders.length) {
            turnThreats.push({ id: own.id, piece: ownName,
              square: sq, defenders_before: defenders.length,
              bishop_colour: own.type === "b"
                ? funSquareColour(sq) : null });
          }
        }
        pendingThreats = turnThreats;
      }
      if (captured) {
        local.captures.push({ ply, by_player: turn === player,
          captured: FUN_PIECE_NAMES[captured.type],
          capturer: pieceName, square: move.to,
          material_before: funMaterialBalance(board, player),
          bishop_active: captured.type === "b" &&
            captured.color === player &&
            funBishopMobility(board, captureSquare) >= 5 });
        if (!firstCapture) {
          firstCapture = { move: fullmove, byPlayer: turn === player };
        }
      }
      if (turn === player) {
        lbump(local.moved, pieceName);
        if (piece.type === "b") {
          const colour = funSquareColour(move.from);
          local.bishops[colour].moves += 1;
          if (captured) local.bishops[colour].captures_by += 1;
        }
        if (captured) lbump(local.capturesBy, pieceName);
        if (piece.type === "q" && piece.id === queenId &&
            queenFirstMove === null) queenFirstMove = fullmove;
        if (piece.type === "k") kingMoves += 1;
        if (move.promotion) {
          gamePromotions += 1;
          lbump(local.promotionsTo, FUN_PIECE_NAMES[move.promotion]);
        }
      } else if (captured && captured.color === player) {
        const capturedName = FUN_PIECE_NAMES[captured.type];
        lbump(local.givenAway, capturedName);
        if (!funAttackers(board, captureSquare, player).length) {
          lbump(local.givenUndefended, capturedName);
        }
        if (captured.type === "b") {
          local.bishops[funSquareColour(captureSquare)]
            .given_away += 1;
        }
      }
      const castledRookId = move.castle
        ? board[funSq(move.castle === "K" ? 7 : 0,
                      piece.color === "w" ? 0 : 7)]?.id
        : null;
      board = funApply(board, move);
      epSquare = move.double
        ? funSq(funFile(move.from), (funRank(move.from) + funRank(move.to)) / 2)
        : null;
      if (turn === player) {
        if (/[#]$/.test(sans[ply])) {
          lbump(local.matesBy, pieceName);
          if (piece.type === "b") {
            local.bishops[funSquareColour(move.to)].mates_by += 1;
          }
        }
        const kingSq = board.findIndex(
          (p) => p && p.type === "k" && p.color === player);
        if (kingSq >= 0) {
          local.kingMaxDistance = Math.max(local.kingMaxDistance,
            Math.abs(funFile(kingSq) - funFile(kingHome)),
            Math.abs(funRank(kingSq) - funRank(kingHome)));
        }
        if (fullmove === 20 && local.bishopPairAtMove20 === null) {
          local.bishopPairAtMove20 = Object.values(originalBishops)
            .every((id) => board.some((p) => p && p.id === id));
        }
        const stillPending = [];
        for (const threat of pendingThreats) {
          const row = local.threats[threat.piece];
          row.threats += 1;
          const bishopRow = threat.bishop_colour
            ? local.bishops[threat.bishop_colour] : null;
          if (bishopRow) bishopRow.threats += 1;
          if (threat.id === piece.id || threat.id === castledRookId) {
            row.moved_away += 1;
            if (bishopRow) bishopRow.active_saves += 1;
            continue;
          }
          const squareNow = board.findIndex(
            (p) => p && p.id === threat.id);
          if (squareNow < 0) { row.ignored_survived += 1; continue; }
          const defendersAfter =
            funAttackers(board, squareNow, player).length;
          const attackersAfter =
            funAttackers(board, squareNow, opponent).length;
          if (defendersAfter > threat.defenders_before ||
              attackersAfter === 0) {
            row.defended += 1;
            if (bishopRow) bishopRow.active_saves += 1;
          } else stillPending.push(threat);
        }
        pendingThreats = stillPending;
      } else {
        for (const threat of pendingThreats) {
          const row = local.threats[threat.piece];
          const bishopRow = threat.bishop_colour
            ? local.bishops[threat.bishop_colour] : null;
          if (captured && captured.id === threat.id) {
            row.captured_next += 1;
            if (bishopRow) bishopRow.captured_next += 1;
          } else row.ignored_survived += 1;
        }
        pendingThreats = [];
      }
    }
    if (!legal) { skipped += 1; continue; }
    for (const threat of pendingThreats) {
      local.threats[threat.piece].ignored_survived += 1;
    }
    parsed += 1;
    for (const [target, source] of [
      [moved, local.moved], [capturesBy, local.capturesBy],
      [givenAway, local.givenAway],
      [givenUndefended, local.givenUndefended],
      [matesBy, local.matesBy],
      [protectedCounts, local.protectedCounts],
      [promotionsTo, local.promotionsTo]]) {
      for (const [k, v] of Object.entries(source)) {
        target[k] = (target[k] || 0) + v;
      }
    }
    for (const name of FUN_THREAT_PIECES) {
      for (const [k, v] of Object.entries(local.threats[name])) {
        threats[name][k] += v;
      }
    }
    for (const colour of ["light", "dark"]) {
      for (const [k, v] of Object.entries(local.bishops[colour])) {
        bishops[colour][k] += v;
      }
      if (board.some((p) => p && p.id === originalBishops[colour])) {
        bishops[colour].original_survived += 1;
      }
    }
    if (Object.values(originalBishops)
        .every((id) => board.some((p) => p && p.id === id))) {
      bishopPair.intact_at_end += 1;
    }
    if (local.bishopPairAtMove20 !== null) {
      bishopPair.games_reached_move20 += 1;
      if (local.bishopPairAtMove20) bishopPair.intact_at_move20 += 1;
    }
    mergeFunTrades(tradeTotals, local.captures);
    kingMaxDistance = Math.max(kingMaxDistance, local.kingMaxDistance);
    if (queenFirstMove !== null) {
      queenFirst.push(queenFirstMove);
      if (queenFirstMove <= 10) queenOutBy10 += 1;
    }
    if (board.some((p) => p && p.id === queenId)) queenSurvived += 1;
    if (game.result === "W") kingMovesInWins.push(kingMoves);
    if (gamePromotions) promotionGames += 1;
    if (firstCapture) {
      firstCaptures.push(firstCapture.move);
      if (firstCapture.byPlayer) playerFirstCapture += 1;
    }
  }
  const top = (obj, exclude = []) => {
    const items = Object.entries(obj)
      .filter(([k, v]) => v > 0 && !exclude.includes(k));
    if (!items.length) return null;
    const [piece, count] = items.sort((a, b) =>
      b[1] - a[1] || (a[0] < b[0] ? 1 : -1))[0];
    return { piece, count };
  };
  const avg = (xs) => xs.length
    ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
  const pctOf = (n, d) => d ? round1((100 * n) / d) : null;
  const threatStats = {};
  for (const name of FUN_THREAT_PIECES) {
    const row = { ...threats[name] };
    row.active_save_pct = pctOf(
      row.moved_away + row.defended, row.threats);
    row.survival_pct = pctOf(
      row.threats - row.captured_next, row.threats);
    threatStats[name] = row;
  }
  const eligible = FUN_THREAT_PIECES
    .filter((n) => threatStats[n].threats >= 30);
  let bodyguard = null, leastSaved = null;
  if (eligible.length) {
    const best = eligible.slice().sort((a, b) =>
      threatStats[b].active_save_pct - threatStats[a].active_save_pct ||
      (a < b ? 1 : -1))[0];
    bodyguard = { piece: best, ...threatStats[best] };
    const worst = eligible.slice().sort((a, b) =>
      threatStats[a].survival_pct - threatStats[b].survival_pct ||
      (a < b ? 1 : -1))[0];
    leastSaved = { piece: worst, ...threatStats[worst] };
  }
  let minorPreference = null;
  if (["bishop", "knight"].every(
      (name) => threatStats[name].threats >= 30)) {
    const bRow = threatStats.bishop, kRow = threatStats.knight;
    const gap = round1(bRow.active_save_pct - kRow.active_save_pct);
    minorPreference = {
      bishop: { ...bRow, given_away_undefended_share: pctOf(
        givenUndefended.bishop || 0, givenAway.bishop || 0) },
      knight: { ...kRow, given_away_undefended_share: pctOf(
        givenUndefended.knight || 0, givenAway.knight || 0) },
      favorite: gap > 0 ? "bishop" : gap < 0 ? "knight" : null,
      active_save_gap_pp: gap,
    };
  }
  const bishopStats = {};
  for (const colour of ["light", "dark"]) {
    const row = { ...bishops[colour] };
    row.original_survival_pct = pctOf(row.original_survived, parsed);
    row.active_save_pct = pctOf(row.active_saves, row.threats);
    bishopStats[colour] = row;
  }
  const bishopMoves = bishopStats.light.moves + bishopStats.dark.moves;
  let preference = null;
  if (bishopMoves) {
    const colour = ["light", "dark"].sort((a, b) =>
      bishopStats[b].moves - bishopStats[a].moves ||
      (a < b ? 1 : -1))[0];
    const share = pctOf(bishopStats[colour].moves, bishopMoves);
    preference = { colour, moves: bishopStats[colour].moves,
      total_bishop_moves: bishopMoves, share_pct: share,
      striking: bishopMoves >= 50 && share >= 55 };
  }
  const bishopPairStats = { ...bishopPair,
    intact_at_move20_pct: pctOf(bishopPair.intact_at_move20,
                                bishopPair.games_reached_move20),
    intact_at_end_pct: pctOf(bishopPair.intact_at_end, parsed),
    games: parsed };
  const trades = { ...tradeTotals,
    by_state: Object.fromEntries(Object.entries(tradeTotals.by_state)
      .map(([state, row]) => [state, { ...row,
        avg_net_per_trade: row.trades
          ? round2(row.net_material / row.trades) : null }])) };
  trades.avg_net_per_trade = trades.trades
    ? round2(trades.net_material / trades.trades) : null;
  trades.bishop_captured_by_knight_pawn_pct = pctOf(
    trades.bishop_captured_by_knight_pawn,
    trades.bishop_captures_total);
  const tip = pieceCoachingTip(trades);
  trades.tip = tip;
  const stats = {
    games: parsed,
    games_parsed: parsed,
    games_skipped: skipped,
    moved, captures_by: capturesBy, given_away: givenAway,
    given_away_undefended: givenUndefended,
    given_away_undefended_share: Object.fromEntries(
      Object.entries(givenAway).map(([name, count]) =>
        [name, pctOf(givenUndefended[name] || 0, count)])),
    mates_by: matesBy, protected: protectedCounts,
    promotions_to: promotionsTo,
    promotions: Object.values(promotionsTo).reduce((a, b) => a + b, 0),
    promotion_games: promotionGames,
    favorite_piece: top(moved, ["pawn"]),
    most_given_away: top(givenAway, ["pawn", "king"]),
    rescue_piece: top(matesBy) || top(capturesBy),
    rescue_basis: Object.keys(matesBy).length ? "checkmates" : "captures",
    most_protected: top(protectedCounts, ["king", "pawn"]),
    threats: threatStats,
    bodyguard_piece: bodyguard,
    least_saved_piece: leastSaved,
    minor_piece_preference: minorPreference,
    bishops: bishopStats,
    bishop_preference: preference,
    bishop_pair: bishopPairStats,
    trades,
    piece_coaching_tip: tip,
    queen: {
      avg_first_move: avg(queenFirst),
      moved_games: queenFirst.length,
      out_by_move_10_pct: pctOf(queenOutBy10, parsed),
      survival_pct: pctOf(queenSurvived, parsed),
      games: parsed,
    },
    king: {
      max_distance_from_home: kingMaxDistance,
      avg_moves_in_wins: avg(kingMovesInWins),
      wins: kingMovesInWins.length,
    },
    first_capture: {
      avg_move: avg(firstCaptures),
      player_first_pct: pctOf(playerFirstCapture, firstCaptures.length),
      games: firstCaptures.length,
    },
  };
  stats.cards = funCards(stats);
  stats.share_text = funShareText(stats);
  return stats;
}


/* Distinctiveness ranking (v0.13): cards are ordered by how unusual
   the value is vs documented typical anchors (audit: knight given
   away / army rallies / trades even are near-universal, so they sink
   unless the margin is large; favorite-child gap and striking
   bishop preference rise). Anchors are judgment calls from the
   7-profile audit, not population percentiles. Share text takes
   the top cards, so it leads with what is actually yours. */
export function cardDistinctiveness(stats, card) {
  const n = stats.games_parsed || 1;
  const margin = (obj, excludePawn = true) => {
    const vals = Object.entries(obj || {})
      .filter(([k]) => !excludePawn || k !== "pawn")
      .map(([, v]) => v).sort((a, b) => b - a);
    return vals.length > 1 && vals[0]
      ? (100 * (vals[0] - vals[1])) / vals[0] : 0;
  };
  switch (card.id) {
    case "favorite":
      return margin(stats.moved) +
        (stats.favorite_piece?.piece !== "knight" ? 15 : 0);
    case "given-away": {
      const piece = stats.most_given_away?.piece;
      const undef = stats.given_away_undefended_share?.[piece];
      return margin(stats.given_away) + (piece !== "knight" ? 15 : 0) +
        (undef != null ? Math.abs(undef - 40) / 2 : 0);
    }
    case "rescue":
      return Math.abs((100 * (stats.rescue_piece?.count || 0)) / n - 6) * 2 +
        (stats.rescue_piece?.piece !== "queen" ? 20 : 0);
    case "favorite-child":
      return Math.abs(stats.minor_piece_preference?.active_save_gap_pp || 0) * 3;
    case "bodyguard":
      return Math.max(0, (stats.bodyguard_piece?.active_save_pct || 70) - 70);
    case "bishop-colour":
      return stats.bishop_preference?.striking
        ? (stats.bishop_preference.share_pct - 50) * 3 : 4;
    case "protected":
      return stats.most_protected?.piece !== "knight" ? 25 : 6;
    case "bishop-pair":
      return Math.abs((stats.bishop_pair?.intact_at_move20_pct ?? 30) - 30);
    case "trade-tip":
      return stats.piece_coaching_tip?.id === "trade_even" ? 5 : 35;
    case "queen":
      return Math.abs((stats.queen?.avg_first_move ?? 12.5) - 12.5) * 4 +
        Math.abs((stats.queen?.out_by_move_10_pct ?? 35) - 35) / 2;
    case "king":
      return Math.abs((stats.king?.avg_moves_in_wins ?? 3.5) - 3.5) * 10 +
        ((stats.king?.max_distance_from_home ?? 7) < 7 ? 10 : 0);
    case "pawns":
      return Math.abs((100 * (stats.promotions || 0)) / n - 8) * 2;
    case "first-capture":
      return Math.abs((stats.first_capture?.player_first_pct ?? 45) - 45) +
        Math.abs((stats.first_capture?.avg_move ?? 6.5) - 6.5) * 5;
    default:
      return 10;
  }
}

export function funCards(stats) {
  const n = stats.games_parsed;
  if (!n) return [];
  const cards = [];
  const fmtN = (x) => Number(x).toLocaleString("en-US");
  const add = (id, title, headline, detail, extra = {}) =>
    cards.push({ id, title, headline, detail, based_on_games: n,
                 ...extra });
  const fav = stats.favorite_piece;
  if (fav) add("favorite", "Your workhorse",
    `Your ${fav.piece} is your favorite piece`,
    `You moved it ${fmtN(fav.count)} times across ${fmtN(n)} games (pawns excluded — they'd win every time).`);
  const given = stats.most_given_away;
  if (given) {
    const undefended = stats.given_away_undefended_share?.[given.piece];
    add("given-away", "Most given away",
      `Your ${given.piece} is the piece you give away most`,
      `Opponents captured it ${fmtN(given.count)} times in ${fmtN(n)} games.${undefended != null ? ` ${Math.round(undefended)}% of those captures found it with no defender at all.` : ""} No shame — now you know which piece to run the en-prise check for. (Pawns: ${fmtN(stats.given_away.pawn || 0)}, they don't count, they're pawns.)`);
  }
  const rescue = stats.rescue_piece;
  if (rescue) add("rescue", "Rescue piece",
    `Your ${rescue.piece} comes to the rescue`,
    `It ${stats.rescue_basis === "checkmates" ? "delivered checkmate" : "made the capture"} ${fmtN(rescue.count)} times across ${fmtN(n)} games — your finisher.`);
  const minor = stats.minor_piece_preference;
  if (minor) {
    // Equal value (3 each): preference, not value-trivial saving.
    const b = minor.bishop, k = minor.knight;
    const headline = minor.favorite === "bishop"
      ? `You save your bishop ${Math.round(b.active_save_pct)}% under threat but your knight only ${Math.round(k.active_save_pct)}% — we know who the favorite child is`
      : minor.favorite === "knight"
      ? `You save your knight ${Math.round(k.active_save_pct)}% under threat but your bishop only ${Math.round(b.active_save_pct)}% — we know who the favorite child is`
      : "Your bishop and knight get equal bodyguard duty";
    const shortHeadline = minor.favorite === "bishop"
      ? `You save bishops ${Math.round(b.active_save_pct)}%, knights ${Math.round(k.active_save_pct)}% — favorite child`
      : minor.favorite === "knight"
      ? `You save knights ${Math.round(k.active_save_pct)}%, bishops ${Math.round(b.active_save_pct)}% — favorite child`
      : headline;
    add("favorite-child", "Favorite child", headline,
      `Bishop and knight are worth the same, so this is preference, not value: threatened ${fmtN(b.threats)} vs ${fmtN(k.threats)} times across ${fmtN(n)} games, actively saved ${Math.round(b.active_save_pct)}% vs ${Math.round(k.active_save_pct)}%, surviving the next move ${Math.round(b.survival_pct)}% vs ${Math.round(k.survival_pct)}%. Given away with no defender: bishop ${b.given_away_undefended_share != null ? `${Math.round(b.given_away_undefended_share)}% of its captures` : "never captured"}, knight ${k.given_away_undefended_share != null ? `${Math.round(k.given_away_undefended_share)}%` : "never captured"}. (Queen and rook save rates are in the details — of course you save those, they're worth more.)`, { short_headline: shortHeadline });
  } else if (stats.bodyguard_piece) {
    const bodyguard = stats.bodyguard_piece;
    add("bodyguard", "Bodyguard piece",
      `You protect your ${bodyguard.piece} like family`,
      `When it was threatened (${fmtN(bodyguard.threats)} times across ${fmtN(n)} games) you moved it or added a defender ${Math.round(bodyguard.active_save_pct)}% of the time, and it survived the next move ${Math.round(bodyguard.survival_pct)}% of the time — your most-guarded piece by choice, not just by habit.`);
  }
  const preference = stats.bishop_preference;
  const bishops = stats.bishops || {};
  if (preference?.striking) {
    const colour = preference.colour;
    const other = colour === "light" ? "dark" : "light";
    add("bishop-colour", "Bishop preference",
      `You're a ${colour}-squared bishop person`,
      `You moved your ${colour}-squared bishop ${fmtN(preference.moves)} times (${Math.round(preference.share_pct)}% of ${fmtN(preference.total_bishop_moves)} bishop moves) across ${fmtN(n)} games, and the original survives ${Math.round(bishops[colour].original_survival_pct)}% of games vs ${Math.round(bishops[other].original_survival_pct)}% for its partner. One bishop does the travelling; make sure the other gets a job too.`);
  }
  const prot = stats.most_protected;
  if (prot) add("protected", "Most protected",
    `Your army rallies around your ${prot.piece}`,
    `At the start of your turns, it was attacked and defended ${fmtN(prot.count)} times in ${fmtN(n)} games — the piece you refuse to lose.`);
  if (preference && !preference.striking &&
      preference.total_bishop_moves >= 50) {
    add("bishop-colour", "Bishop preference",
      "Your bishops share the work",
      `${Math.round(preference.share_pct)}% of your ${fmtN(preference.total_bishop_moves)} bishop moves are the ${preference.colour}-squared bishop across ${fmtN(n)} games — close to even, both bishops employed.`);
  }
  const pair = stats.bishop_pair || {};
  if (pair.games_reached_move20 >= 30 &&
      pair.intact_at_move20_pct != null) {
    add("bishop-pair", "Bishop pair",
      `You keep both bishops to move 20 in ${Math.round(pair.intact_at_move20_pct)}% of games`,
      `Based on ${fmtN(pair.games_reached_move20)} games that reached your 20th move. The pair is a long-term asset — trading one away should buy something concrete.`);
  }
  const tip = stats.piece_coaching_tip;
  if (tip) add("trade-tip", "Piece coaching", tip.headline, tip.detail);
  const queen = stats.queen || {};
  if (queen.avg_first_move != null) add("queen", "Queen adventures",
    `Your queen joins the party around move ${Math.round(queen.avg_first_move)}`,
    `She's out by move 10 in ${Math.round(queen.out_by_move_10_pct)}% of games and still standing at the end in ${Math.round(queen.survival_pct)}% of ${fmtN(queen.games)} games.`);
  const king = stats.king || {};
  if (king.max_distance_from_home) add("king", "King walks",
    `Your king has wandered ${king.max_distance_from_home} squares from home`,
    king.avg_moves_in_wins != null
      ? `In your wins he moves ${king.avg_moves_in_wins.toFixed(1)} times a game on average, based on ${fmtN(king.wins)} wins — a fighting king, not a bystander.`
      : `Based on ${fmtN(n)} games.`);
  if (stats.promotions) {
    const to = stats.promotions_to;
    const favourite = Object.keys(to).sort((a, b) => to[b] - to[a])[0] || "queen";
    add("pawns", "Pawn heroes",
      `${fmtN(stats.promotions)} of your pawns made it all the way`,
      `Promotions in ${fmtN(stats.promotion_games)} of ${fmtN(n)} games, most often to a ${favourite}.`);
  }
  const first = stats.first_capture || {};
  if (first.avg_move != null) add("first-capture", "First blood",
    `First capture lands around move ${Math.round(first.avg_move)}`,
    `You make it ${Math.round(first.player_first_pct)}% of the time, based on ${fmtN(first.games)} games with a capture.`);
  for (const card of cards) {
    card.distinctiveness = round1(cardDistinctiveness(stats, card));
  }
  return cards
    .map((card, i) => [card, i])
    .sort((a, b) => b[0].distinctiveness - a[0].distinctiveness || a[1] - b[1])
    .map(([card]) => card);
}
export function funShareText(stats) {
  const cards = stats.cards || funCards(stats);
  if (!cards.length) return "";
  const glyph = (card) => {
    for (const name of Object.keys(FUN_GLYPHS)) {
      if (card.headline.includes(name)) return FUN_GLYPHS[name];
    }
    return "♟";
  };
  return [`My Blunder Atlas piece personality (based on ${Number(stats.games_parsed).toLocaleString("en-US")} games):`,
    ...cards.slice(0, 5).map((c) => `${glyph(c)} ${c.headline}`),
    "Your personal chess coach, trained on your own games — msreekumar.github.io/blunder-atlas",
  ].join("\n");
}


/* ------------------------------------------------------------------ */
/* Warrior archetype (v0.9): how you fight, from verified signals.   */
/* Mirror of src/blunder_atlas/archetype.py Layer-0 + fun-stats      */
/* rules (the demo has no engine snapshot; locally, conversion/save  */
/* can enrich Precision/Resilience and are labelled there). Five     */
/* axes 0-100, every axis citing its numbers; components with too    */
/* little evidence drop out and weights renormalise. Under 30 games  */
/* the archetype is still forming; 30-99 provisional; 100+           */
/* established. Names are identity-positive — no insult labels.      */
/* ------------------------------------------------------------------ */
export const SITE_URL = "https://msreekumar.github.io/blunder-atlas/";
export const ARCHETYPE_MIN_FORMING = 30;
export const ARCHETYPE_MIN_ESTABLISHED = 100;
export const AXIS_LABELS = {
  aggression: "Aggression", resilience: "Resilience",
  precision: "Precision", patience: "Patience", chaos: "Chaos",
};
export const ARCHETYPES = {
  relentless_attacker: { title: "The Relentless Attacker", glyph: "⚔️",
    tagline: "You don't wait for the position to come to you — you go and take it." },
  fortress: { title: "The Fortress", glyph: "🏰",
    tagline: "Hard to break, patient under pressure, and still standing when the dust settles." },
  surgeon: { title: "The Surgeon", glyph: "🎯",
    tagline: "Precise, economical, and ruthless about turning small edges into full points." },
  comeback_artist: { title: "The Comeback Artist", glyph: "🔥",
    tagline: "You make opponents earn every point — losing positions are where you get dangerous." },
  night_owl_warrior: { title: "The Night-Owl Warrior", glyph: "🦉",
    tagline: "Your battles happen after dark, and you keep showing up for them." },
  endgame_grinder: { title: "The Endgame Grinder", glyph: "♟️",
    tagline: "Long games are your home turf — you squeeze until something gives." },
  chaos_merchant: { title: "The Chaos Merchant", glyph: "🌀",
    tagline: "Varied openings, early adventures, positions nobody has a script for — including you, and that's the point." },
  complete_warrior: { title: "The Complete Warrior", glyph: "🛡️",
    tagline: "No single weapon defines you — you fight the position in front of you." },
  warrior_in_formation: { title: "The Warrior in Formation", glyph: "🌱",
    tagline: "Your fighting style is still forming — a few more battles and it will name itself." },
};
const archFmt = (n) => Number(n || 0).toLocaleString("en-US");
const archPct = (n, d) => (d ? round1((100 * n) / d) : null);
const archScale = (value, low, high) => value == null ? null
  : Math.max(0, Math.min(100, (100 * (value - low)) / (high - low)));
function archRound(value) { // half-to-even, like Python round()
  const floor = Math.floor(value), diff = value - floor;
  if (diff > 0.5 + 1e-9) return floor + 1;
  if (diff < 0.5 - 1e-9) return floor;
  return floor % 2 === 0 ? floor : floor + 1;
}

function archetypeFunSignals(funStats) {
  const fun = funStats || {};
  const queen = fun.queen || {}, first = fun.first_capture || {},
        king = fun.king || {};
  const parsed = fun.games_parsed || 0;
  return {
    fun_games: parsed,
    queen_out_by_10_pct: queen.out_by_move_10_pct ?? null,
    queen_avg_first_move: queen.avg_first_move ?? null,
    queen_survival_pct: queen.survival_pct ?? null,
    first_capture_avg_move: first.avg_move ?? null,
    first_capture_player_pct: first.player_first_pct ?? null,
    first_capture_games: first.games || 0,
    promotions: fun.promotions || 0,
    promotions_per_100: archPct(fun.promotions || 0, parsed),
    king_avg_moves_in_wins: king.avg_moves_in_wins ?? null,
  };
}
function archetypeSummarySignals(summary) {
  const sections = summary?.sections || {};
  const overall = (sections.overall || [])[0] || {};
  const games = overall.n || summary?.games || 0;
  const wins = overall.wins || 0, draws = overall.draws || 0,
        losses = overall.losses || 0;
  const term = Object.fromEntries(
    (sections.by_termination || []).map((r) => [r.label, r]));
  const mate = term.checkmated || {}, resigned = term.resigned || {};
  const afterLoss = (sections.after_previous || [])
    .find((r) => r.label === "after a L") || null;
  const dayparts = sections.by_daypart_vs_expected || [];
  const timed = dayparts.reduce((a, r) => a + (r.n || 0), 0);
  const night = dayparts
    .filter((r) => ["23:00-02:00", "02:00-06:00"].includes(r.label))
    .reduce((a, r) => a + (r.n || 0), 0);
  let best = null;
  for (const row of dayparts) {
    if ((row.n || 0) >= 100 && row.residual_pp != null &&
        (!best || row.residual_pp > best.residual_pp)) best = row;
  }
  return {
    games, wins, draws, losses,
    score_pct: overall.score_pct ?? null,
    residual_pp: overall.residual_pp ?? null,
    accuracy: summary?.mean_player_accuracy ?? null,
    accuracy_games: summary?.accuracy_games || 0,
    mate_wins: mate.wins || 0,
    mate_win_share: archPct(mate.wins || 0, wins),
    mate_losses: mate.losses || 0,
    mate_loss_share: archPct(mate.losses || 0, losses),
    resign_losses: resigned.losses || 0,
    resign_loss_share: archPct(resigned.losses || 0, losses),
    draw_rate: archPct(draws, games),
    after_loss_score: afterLoss?.score_pct ?? null,
    after_loss_games: afterLoss?.n || 0,
    after_loss_delta: afterLoss && overall.score_pct != null
      ? round1(afterLoss.score_pct - overall.score_pct) : null,
    night_games: night, timed_games: timed,
    night_share: archPct(night, timed),
    best_daypart: best?.label ?? null,
    best_daypart_residual: best?.residual_pp ?? null,
    best_daypart_games: best?.n || 0,
  };
}
export function archetypeSignalsFromSummary(summary, funStats = null) {
  return {
    ...archetypeSummarySignals(summary),
    avg_moves: null, move_games: 0, short_wins: 0,
    short_win_share: null, long_games: 0, long_game_share: null,
    distinct_openings: null, named_opening_games: 0,
    top_opening_share: null, effective_openings: null,
    gambit_games: 0, gambit_share: null,
    ...archetypeFunSignals(funStats),
    conversion_pct: null, conversion_games: 0,
    save_pct: null, save_games: 0, engine_enriched: false,
  };
}
export function archetypeSignals(games, summary, funStats = null) {
  const signals = archetypeSignalsFromSummary(summary, funStats);
  const list = games || [];
  const moveCounts = list.map((g) => g.move_count).filter(Boolean);
  const winMoves = list.filter((g) => g.result === "W")
    .map((g) => g.move_count).filter(Boolean);
  const shortWins = winMoves.filter((m) => m <= 25).length;
  const longGames = moveCounts.filter((m) => m >= 40).length;
  const openings = new Map();
  for (const g of list) {
    if (g.opening && !isPlaceholderOpening(g.opening)) {
      openings.set(g.opening, (openings.get(g.opening) || 0) + 1);
    }
  }
  const named = [...openings.values()].reduce((a, n) => a + n, 0);
  let effective = null;
  if (named) {
    const herfindahl = [...openings.values()]
      .reduce((a, n) => a + (n / named) ** 2, 0);
    effective = herfindahl ? round1(1 / herfindahl) : null;
  }
  const gambitGames = [...openings.entries()]
    .filter(([name]) => name.toLowerCase().includes("gambit"))
    .reduce((a, [, n]) => a + n, 0);
  return {
    ...signals,
    avg_moves: moveCounts.length
      ? round1(moveCounts.reduce((a, m) => a + m, 0) / moveCounts.length)
      : null,
    move_games: moveCounts.length,
    short_wins: shortWins,
    short_win_share: archPct(shortWins, winMoves.length),
    long_games: longGames,
    long_game_share: archPct(longGames, moveCounts.length),
    distinct_openings: named ? openings.size : null,
    named_opening_games: named,
    top_opening_share: named
      ? archPct(Math.max(...openings.values()), named) : null,
    effective_openings: effective,
    gambit_games: gambitGames,
    gambit_share: archPct(gambitGames, named),
  };
}

function archComponent(id, label, value, low, high, weight, display,
                       gate = true) {
  if (value == null || !gate) return null;
  return { id, label, value, score: archRound(archScale(value, low, high)),
           weight, display };
}
function archAxis(id, components) {
  const live = components.filter(Boolean);
  if (!live.length) {
    return { id, label: AXIS_LABELS[id], score: null,
             components: [], evidence: [] };
  }
  const totalWeight = live.reduce((a, c) => a + c.weight, 0);
  return { id, label: AXIS_LABELS[id],
    score: archRound(live.reduce((a, c) => a + c.score * c.weight, 0)
                     / totalWeight),
    components: live, evidence: live.map((c) => c.display) };
}
export function computeAxes(s) {
  const games = s.games || 0, wins = s.wins || 0, losses = s.losses || 0;
  const funOk = (s.fun_games || 0) >= ARCHETYPE_MIN_FORMING;
  const axes = {};
  axes.aggression = archAxis("aggression", [
    archComponent("mate_wins", "Wins by checkmate", s.mate_win_share,
      5, 45, 30,
      `${s.mate_win_share}% of wins end in checkmate (${archFmt(s.mate_wins)} of ${archFmt(wins)} wins)`,
      wins >= 20),
    archComponent("queen_early", "Queen out early",
      s.queen_out_by_10_pct, 5, 70, 20,
      `queen out by move 10 in ${s.queen_out_by_10_pct}% of games (based on ${archFmt(s.fun_games)} games)`,
      funOk),
    archComponent("short_wins", "Short wins", s.short_win_share,
      5, 50, 25,
      `${s.short_win_share}% of wins finish by move 25 (${archFmt(s.short_wins)} wins)`,
      wins >= 20 && (s.move_games || 0) >= 30),
    archComponent("first_capture", "First capture",
      s.first_capture_player_pct, 35, 65, 15,
      `you make the first capture ${s.first_capture_player_pct}% of the time (based on ${archFmt(s.first_capture_games)} games)`,
      funOk && (s.first_capture_games || 0) >= 30),
    archComponent("early_contact", "Early contact",
      s.first_capture_avg_move, 10, 4, 10,
      `first capture lands around move ${s.first_capture_avg_move} on average`,
      funOk && (s.first_capture_games || 0) >= 30),
  ]);
  const nonResign = s.resign_loss_share == null
    ? null : round1(100 - s.resign_loss_share);
  axes.resilience = archAxis("resilience", [
    archComponent("never_resign", "Fights to the end", nonResign,
      50, 95, 30,
      `only ${s.resign_loss_share}% of losses end in resignation (${archFmt(s.resign_losses)} of ${archFmt(losses)} losses) — opponents have to finish the job`,
      losses >= 20),
    archComponent("mate_losses", "Games go the distance",
      s.mate_loss_share, 20, 75, 20,
      `${s.mate_loss_share}% of losses end in checkmate (${archFmt(s.mate_losses)} of ${archFmt(losses)}) — you stay in the fight`,
      losses >= 20),
    archComponent("after_loss", "Steadiness after a loss",
      s.after_loss_delta, -10, 5, 25,
      `after a loss you score ${s.after_loss_score} points per 100 games vs ${s.score_pct} overall (based on ${archFmt(s.after_loss_games)} games)`,
      (s.after_loss_games || 0) >= 30),
    archComponent("save_rate", "Engine save rate", s.save_pct,
      10, 50, 25,
      `engine-checked: ${s.save_pct} points per 100 clearly-losing games (based on ${archFmt(s.save_games)} games)`,
      (s.save_games || 0) >= 30),
  ]);
  axes.precision = archAxis("precision", [
    archComponent("accuracy", "Move accuracy", s.accuracy, 55, 92, 45,
      `average accuracy ${s.accuracy} (based on ${archFmt(s.accuracy_games)} games reporting it)`,
      (s.accuracy_games || 0) >= 30),
    archComponent("vs_expected", "Outscoring your rating",
      s.residual_pp, -5, 5, 30,
      s.residual_pp == null ? ""
        : `${s.residual_pp > 0 ? "+" : ""}${s.residual_pp} points per 100 games vs what the ratings predicted (based on ${archFmt(games)} games)`,
      games >= 30),
    archComponent("conversion", "Engine conversion", s.conversion_pct,
      40, 85, 25,
      `engine-checked: ${s.conversion_pct} points per 100 clearly-winning games (based on ${archFmt(s.conversion_games)} games)`,
      (s.conversion_games || 0) >= 30),
  ]);
  axes.patience = archAxis("patience", [
    archComponent("avg_moves", "Game length", s.avg_moves, 25, 55, 30,
      `games last ${s.avg_moves} moves on average (based on ${archFmt(s.move_games)} games)`,
      (s.move_games || 0) >= 30),
    archComponent("long_games", "Long games", s.long_game_share,
      10, 70, 25,
      `${s.long_game_share}% of games reach move 40 (${archFmt(s.long_games)} games)`,
      (s.move_games || 0) >= 30),
    archComponent("draws", "Draws held", s.draw_rate, 0, 20, 20,
      `${s.draw_rate}% of games are draws (${archFmt(s.draws)} of ${archFmt(games)})`,
      games >= 30),
    archComponent("queen_late", "Queen waits her moment",
      s.queen_avg_first_move, 6, 18, 15,
      `queen first moves around move ${s.queen_avg_first_move} on average`,
      funOk),
    archComponent("queen_survival", "Queen survives",
      s.queen_survival_pct, 20, 80, 10,
      `original queen still standing at the end in ${s.queen_survival_pct}% of games`,
      funOk),
  ]);
  const effective = s.effective_openings;
  let variety = effective
    ? round1((100 * Math.log(Math.max(effective, 1) / 3)) / Math.log(40 / 3))
    : null;
  if (variety != null) variety = Math.max(0, Math.min(100, variety));
  const queenGone = s.queen_survival_pct == null
    ? null : round1(100 - s.queen_survival_pct);
  axes.chaos = archAxis("chaos", [
    archComponent("opening_variety", "Opening variety", variety,
      0, 100, 30,
      `${archFmt(s.distinct_openings)} different openings across ${archFmt(s.named_opening_games)} games (about ${effective} effective openings; your most played is ${s.top_opening_share}% of games)`,
      (s.named_opening_games || 0) >= 30),
    archComponent("gambits", "Gambit appetite", s.gambit_share, 0, 25, 20,
      `${s.gambit_share}% of named-opening games are gambits (${archFmt(s.gambit_games)} games)`,
      (s.named_opening_games || 0) >= 30),
    archComponent("queen_adventures", "Queen adventures",
      s.queen_out_by_10_pct, 5, 70, 20,
      `queen out by move 10 in ${s.queen_out_by_10_pct}% of games`, funOk),
    archComponent("queen_risk", "Queen lives dangerously", queenGone,
      20, 80, 15,
      `queen is gone by the end in ${queenGone}% of games`, funOk),
    archComponent("promotions", "Pawn heroes", s.promotions_per_100,
      0, 15, 15,
      `${archFmt(s.promotions)} promotions (${s.promotions_per_100} per 100 games)`,
      funOk),
  ]);
  return axes;
}

function archetypeDescription(id, s, axes) {
  const games = archFmt(s.games);
  switch (id) {
    case "relentless_attacker":
      return `${s.mate_win_share}% of your wins end in checkmate and your queen is out by move 10 in ${s.queen_out_by_10_pct}% of games, based on ${games} games — you create the problems.`;
    case "fortress":
      return `Games against you last ${s.avg_moves} moves on average and ${s.long_game_share}% reach move 40, based on ${games} games — breaking you takes work.`;
    case "surgeon": {
      const bits = [];
      if (s.accuracy != null) bits.push(`average accuracy ${s.accuracy} over ${archFmt(s.accuracy_games)} games`);
      if (s.conversion_pct != null) bits.push(`${s.conversion_pct} points per 100 clearly-winning games (engine-checked)`);
      return `Precision is the signature: ${bits.join("; ")}, based on ${games} games.`;
    }
    case "comeback_artist": {
      const bits = [`only ${s.resign_loss_share}% of your losses end in resignation`];
      if (s.save_pct != null) bits.push(`you still score ${s.save_pct} points per 100 clearly-losing games (engine-checked, based on ${archFmt(s.save_games)} games)`);
      else if (s.after_loss_score != null) bits.push(`after a loss you score ${s.after_loss_score} points per 100 games`);
      return `${bits.join("; ")}, based on ${games} games.`;
    }
    case "night_owl_warrior":
      return `${s.night_share}% of your timed games end between 11pm and 6am (${archFmt(s.night_games)} of ${archFmt(s.timed_games)}), and your resilience scores ${axes.resilience.score} — the night shift suits your fight.`;
    case "endgame_grinder":
      return `${s.long_game_share}% of your games reach move 40 and ${archFmt(s.promotions)} of your pawns promoted, based on ${games} games — you win the long argument.`;
    case "chaos_merchant":
      return `${archFmt(s.distinct_openings)} different openings and gambits in ${s.gambit_share}% of named-opening games, based on ${games} games — predictable is not on the menu.`;
    case "warrior_in_formation":
      return `Based on ${games} games so far. Around ${ARCHETYPE_MIN_FORMING} games a provisional archetype appears; ${ARCHETYPE_MIN_ESTABLISHED}+ makes it established.`;
    default: {
      const ranked = Object.values(axes)
        .filter((a) => a.score != null).sort((a, b) => b.score - a.score);
      const top = ranked.slice(0, 2)
        .map((a) => `${a.label} ${a.score}`).join(" and ");
      return `Your strongest axes are ${top}, based on ${games} games — balanced, adaptable, hard to prepare for.`;
    }
  }
}

export function computeArchetype(signals) {
  const s = signals;
  const axes = computeAxes(s);
  const score = Object.fromEntries(Object.entries(axes)
    .map(([k, v]) => [k, v.score ?? 0]));
  const games = s.games || 0;
  const confidence = games < ARCHETYPE_MIN_FORMING ? "forming"
    : games < ARCHETYPE_MIN_ESTABLISHED ? "provisional" : "established";
  const longComponent = axes.patience.components
    .find((c) => c.id === "long_games")?.score ?? score.patience;
  /* v0.13 calibration (7-profile audit): Chaos/Surgeon absorbed
     6/7 primaries at 63/65, so those gates rose to 68/70; rarer
     labels (Attacker/Fortress/Comeback/Grinder) eased slightly so
     genuinely extreme axes can win. Night-Owl unchanged: 79%
     night games must stay Night-Owl. */
  const candidates = [];
  if (score.aggression >= 58) {
    candidates.push([score.aggression, "relentless_attacker"]);
  }
  if (score.patience >= 55 &&
      0.55 * score.patience + 0.45 * score.resilience >= 60) {
    candidates.push([round1(0.55 * score.patience
                            + 0.45 * score.resilience), "fortress"]);
  }
  if (score.precision >= 70) candidates.push([score.precision, "surgeon"]);
  if (score.resilience >= 65) {
    candidates.push([score.resilience, "comeback_artist"]);
  }
  if ((s.night_share || 0) >= 55 && (s.timed_games || 0) >= 30) {
    candidates.push([round1(0.85 * s.night_share
                            + 0.15 * score.resilience),
                     "night_owl_warrior"]);
  }
  if (0.6 * score.patience + 0.4 * longComponent >= 58 &&
      (s.long_game_share || 0) >= 40 &&
      (s.promotions_per_100 || 0) >= 6.5) {
    candidates.push([round1(0.6 * score.patience
                            + 0.4 * longComponent), "endgame_grinder"]);
  }
  if (score.chaos >= 68) candidates.push([score.chaos, "chaos_merchant"]);
  const order = Object.keys(ARCHETYPES);
  candidates.sort((a, b) => b[0] - a[0]
    || order.indexOf(a[1]) - order.indexOf(b[1]));

  let primaryId, secondary = null;
  if (confidence === "forming") {
    primaryId = "warrior_in_formation";
  } else if (candidates.length) {
    primaryId = candidates[0][1];
    const next = candidates.slice(1).find(([strength]) => strength >= 58);
    if (next) {
      secondary = { id: next[1], ...ARCHETYPES[next[1]],
                    strength: next[0],
                    description: archetypeDescription(next[1], s, axes) };
    }
  } else {
    primaryId = "complete_warrior";
  }
  return {
    primary: { id: primaryId, ...ARCHETYPES[primaryId],
      strength: candidates.length && confidence !== "forming"
        ? candidates[0][0] : null,
      description: archetypeDescription(primaryId, s, axes) },
    secondary, axes, signals: s, games, confidence,
    engine_enriched: Boolean(s.engine_enriched),
    basis: "Layer-0 patterns + piece personality"
      + (s.engine_enriched
         ? " + engine conversion/save (local snapshot)" : ""),
  };
}
export function archetypeForGames(games, summary, funStats = null) {
  return computeArchetype(archetypeSignals(games, summary, funStats));
}
export function archetypeForSummary(summary, funStats = null) {
  return computeArchetype(
    archetypeSignalsFromSummary(summary, funStats));
}

export function compareLink(username = null, source = "chesscom") {
  return SITE_URL + (username
    ? `?vs=${encodeURIComponent(username)}` +
      (normalizeSource(source) === "lichess" ? "&src=lichess" : "")
    : "");
}

/* Desktop browsers often have no file-capable Web Share, but Chrome /
   Edge (and Safari 13.1+) can put a PNG on the clipboard for pasting
   into WhatsApp Web / LinkedIn. Detect that honestly: clipboard.write
   plus ClipboardItem, respecting ClipboardItem.supports when present. */
export function canCopyPngToClipboard(
    nav = typeof navigator !== "undefined" ? navigator : null,
    ClipboardItemCtor = typeof ClipboardItem !== "undefined"
      ? ClipboardItem : null) {
  if (!nav?.clipboard?.write || !ClipboardItemCtor) return false;
  try {
    return typeof ClipboardItemCtor.supports !== "function" ||
      ClipboardItemCtor.supports("image/png");
  } catch { return false; }
}
export async function copyPngBlobToClipboard(blobOrPromise, nav, ctor) {
  const clipboardNav = nav === undefined
    ? (typeof navigator !== "undefined" ? navigator : null) : nav;
  const ClipboardItemCtor = ctor === undefined
    ? (typeof ClipboardItem !== "undefined" ? ClipboardItem : null) : ctor;
  if (!canCopyPngToClipboard(clipboardNav, ClipboardItemCtor)) return false;
  try {
    /* Passing the promise (not an awaited blob) keeps the write inside
       the click's user-activation window where Safari requires it. */
    await clipboardNav.clipboard.write([
      new ClipboardItemCtor({ "image/png": blobOrPromise })]);
    return true;
  } catch { return false; }
}
export function copyCardImageLabel(canCopy) {
  return canCopy ? "Copy card image"
    : "Copy card image (downloads instead)";
}
export function canShareCardFile(nav, file) {
  try {
    return Boolean(file && nav?.share && nav?.canShare?.({ files: [file] }));
  } catch { return false; }
}

export function personalityShareText(archetype, funStats = null,
                                     username = null, source = "chesscom") {
  const primary = archetype.primary;
  const secondary = archetype.secondary;
  let title = primary.title;
  if (secondary) title += ` (with a streak of ${secondary.title})`;
  const lines = [`${primary.glyph} I'm ${title} — based on ${archFmt(archetype.games)} games.`];
  const axisBits = Object.keys(AXIS_LABELS)
    .filter((k) => archetype.axes?.[k]?.score != null)
    .map((k) => `${AXIS_LABELS[k]} ${archetype.axes[k].score}`);
  if (axisBits.length) lines.push(`⚔️ ${axisBits.join(" · ")}`);
  const glyph = (card) => {
    for (const name of Object.keys(FUN_GLYPHS)) {
      if (card.headline.includes(name)) return FUN_GLYPHS[name];
    }
    return "♟";
  };
  lines.push(...(funStats?.cards || []).slice(0, 3)
    .map((c) => `${glyph(c)} ${c.headline}`));
  const link = compareLink(username, source);
  lines.push(`Compare yours — what's your warrior personality? ${link}`);
  lines.push("Blunder Atlas — your personal chess coach, trained on your own games.");
  return lines.join("\n");
}
export function comparePromptFromSearch(search) {
  try {
    const vs = new URLSearchParams(search || "").get("vs");
    return vs && /^[A-Za-z0-9][A-Za-z0-9_-]{2,24}$/.test(vs) ? vs : null;
  } catch { return null; }
}
export function compareSourceFromSearch(search) {
  try {
    return normalizeSource(new URLSearchParams(search || "").get("src"));
  } catch { return "chesscom"; }
}

/* Share-card canvas (1080x1350 portrait: phone + social friendly).
   System fonts and drawn shapes/glyphs only — no external assets. */
export const SHARE_CARD_WIDTH = 1080;
export const SHARE_CARD_HEIGHT = 1350;
export function wrapCanvasText(ctx, text, maxWidth) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    const trial = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(trial).width > maxWidth) {
      lines.push(line);
      line = word;
    } else line = trial;
  }
  if (line) lines.push(line);
  return lines;
}
export function drawShareCard(canvas, archetype, funStats = null,
                              username = null, source = "chesscom") {
  const ctx = canvas.getContext("2d");
  const W = SHARE_CARD_WIDTH, H = SHARE_CARD_HEIGHT;
  canvas.width = W;
  canvas.height = H;
  const ink = "#f2ead9", muted = "#c9b995", accent = "#d9a441",
        green = "#9fd07a", panel = "#282118", line = "#4a3d28";
  ctx.fillStyle = "#171310";
  ctx.fillRect(0, 0, W, H);
  // Checkerboard band, drawn.
  const sq = 54;
  for (let r = 0; r < 2; r++) {
    for (let f = 0; f < W / sq; f++) {
      ctx.fillStyle = (f + r) % 2 ? "#241c12" : "#1d1710";
      ctx.fillRect(f * sq, r * sq, sq, sq);
      ctx.fillRect(f * sq, H - (r + 1) * sq, sq, sq);
    }
  }
  ctx.strokeStyle = accent;
  ctx.lineWidth = 4;
  ctx.strokeRect(36, 36, W - 72, H - 72);
  const left = 84, width = W - left * 2;
  let y = 128;
  ctx.textAlign = "left";
  ctx.fillStyle = accent;
  ctx.font = "700 34px system-ui, sans-serif";
  ctx.fillText("♞ BLUNDER ATLAS · WARRIOR PERSONALITY", left, y);
  y += 76;
  ctx.fillStyle = ink;
  ctx.font = "800 44px system-ui, sans-serif";
  ctx.fillText(username ? `@${username}` : "My chess personality",
               left, y);
  y += 30;
  ctx.fillStyle = muted;
  ctx.font = "400 32px system-ui, sans-serif";
  ctx.fillText(`based on ${archFmt(archetype.games)} games`, left, y + 34);
  y += 96;
  ctx.font = "64px system-ui, sans-serif";
  ctx.fillText(archetype.primary.glyph, left, y + 56);
  ctx.fillStyle = ink;
  ctx.font = "800 60px system-ui, sans-serif";
  const titleLines = wrapCanvasText(
    ctx, archetype.primary.title, width - 140);
  titleLines.forEach((text, i) => {
    ctx.fillText(text, left + 140, y + 40 + i * 68);
  });
  y += Math.max(104, titleLines.length * 68 + 24);
  if (archetype.secondary) {
    ctx.fillStyle = green;
    ctx.font = "700 36px system-ui, sans-serif";
    ctx.fillText(`with a streak of ${archetype.secondary.title}`,
                 left + 140, y);
    y += 46;
  }
  ctx.fillStyle = muted;
  ctx.font = "400 34px system-ui, sans-serif";
  for (const text of wrapCanvasText(
      ctx, archetype.primary.tagline, width)) {
    ctx.fillText(text, left, y);
    y += 42;
  }
  y += 18;
  // Axis bars.
  for (const axisId of Object.keys(AXIS_LABELS)) {
    const axis = archetype.axes?.[axisId];
    if (!axis || axis.score == null) continue;
    ctx.fillStyle = ink;
    ctx.font = "700 32px system-ui, sans-serif";
    ctx.fillText(axis.label, left, y + 30);
    const barX = left + 250, barW = width - 250 - 92;
    ctx.fillStyle = panel;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(barX, y, barW, 34, 17);
    else ctx.rect(barX, y, barW, 34);
    ctx.fill();
    ctx.fillStyle = axisId === "resilience" || axisId === "precision"
      ? green : accent;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(barX, y, Math.max(34, (barW * axis.score) / 100),
                    34, 17);
    } else ctx.rect(barX, y, Math.max(34, (barW * axis.score) / 100), 34);
    ctx.fill();
    ctx.fillStyle = ink;
    ctx.font = "800 34px system-ui, sans-serif";
    ctx.fillText(String(axis.score), barX + barW + 22, y + 30);
    y += 54;
  }
  y += 16;
  ctx.strokeStyle = line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(left + width, y);
  ctx.stroke();
  y += 48;
  ctx.fillStyle = accent;
  ctx.font = "700 32px system-ui, sans-serif";
  ctx.fillText("MY PIECE PERSONALITY", left, y);
  y += 48;
  ctx.fillStyle = ink;
  const glyph = (card) => {
    for (const name of Object.keys(FUN_GLYPHS)) {
      if (card.headline.includes(name)) return FUN_GLYPHS[name];
    }
    return "♟";
  };
  for (const card of (funStats?.cards || []).slice(0, 3)) {
    let text = `${glyph(card)} ${card.short_headline || card.headline}`;
    // Shrink stepwise before truncating; truncate only at a word
    // boundary so a headline never ends mid-thought/mid-word.
    for (const size of [34, 32, 30, 28]) {
      ctx.font = `400 ${size}px system-ui, sans-serif`;
      if (ctx.measureText(text).width <= width) break;
    }
    if (ctx.measureText(text).width > width) {
      const words = text.split(" ");
      let fitted = "";
      for (const word of words) {
        const candidate = fitted ? `${fitted} ${word}` : word;
        if (ctx.measureText(`${candidate}…`).width > width) break;
        fitted = candidate;
      }
      text = fitted ? `${fitted}…` : "…";
    }
    ctx.fillText(text, left, y);
    y += 50;
  }
  ctx.fillStyle = muted;
  ctx.font = "400 30px system-ui, sans-serif";
  ctx.fillText("Compare yours — what's your warrior personality?",
               left, H - 178);
  ctx.fillStyle = accent;
  ctx.font = "700 32px system-ui, sans-serif";
  ctx.fillText(username
    ? `msreekumar.github.io/blunder-atlas/?vs=${username}` +
      (normalizeSource(source) === "lichess" ? "&src=lichess" : "")
    : "msreekumar.github.io/blunder-atlas", left, H - 132);
  return canvas;
}

/* ------------------------------------------------------------------ */
/* Returning-visitor storage (v0.7.1, local-first, no accounts).      */
/* Only preferences, analysis *summaries* (never raw games), the     */
/* week checklist, and drill progress are kept, in this browser's    */
/* localStorage under versioned keys. Nothing is sent to a server.   */
/* ------------------------------------------------------------------ */
export const STORAGE_VERSION = 1;
export const STORAGE_KEYS = {
  prefs: "blunder-atlas:v1:prefs",
  analyses: "blunder-atlas:v1:analyses",
  drills: "blunder-atlas:v1:drills",
  weekPrefix: "blunder-atlas-week:",
};
export const MAX_SAVED_ANALYSES = 5;
export const MAX_ANALYSES_BYTES = 1_500_000;

function storageGet(storage, key) {
  try { return storage?.getItem(key) ?? null; } catch { return null; }
}
function storageSet(storage, key, value) {
  storage.setItem(key, value); // may throw quota — callers handle
}
function storageRemove(storage, key) {
  try { storage?.removeItem(key); } catch { /* ignore */ }
}
function readVersioned(storage, key, fallback) {
  const raw = storageGet(storage, key);
  if (raw == null) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== STORAGE_VERSION) {
      storageRemove(storage, key); // version mismatch: clear safely
      return fallback;
    }
    return parsed;
  } catch {
    storageRemove(storage, key); // corrupted: clear safely
    return fallback;
  }
}
function allStorageKeys(storage) {
  const keys = [];
  try {
    if (typeof storage?.keys === "function") return [...storage.keys()];
    for (let i = 0; i < (storage?.length || 0); i++) keys.push(storage.key(i));
  } catch { /* ignore */ }
  return keys.filter(Boolean);
}

export function loadPrefs(storage) {
  const prefs = readVersioned(storage, STORAGE_KEYS.prefs, null);
  if (!prefs || typeof prefs.username !== "string") return null;
  return { username: prefs.username, months: prefs.months ?? 12,
           tz: prefs.tz || "America/Los_Angeles",
           source: normalizeSource(prefs.source) };
}
export function savePrefs(storage, prefs) {
  try {
    storageSet(storage, STORAGE_KEYS.prefs,
      JSON.stringify({ version: STORAGE_VERSION, ...prefs }));
    return true;
  } catch { return false; }
}

export function analysisKey(username, months, tz, source = "chesscom") {
  // Chess.com keeps the pre-v0.10 key format so saved reviews migrate
  // in place; Lichess entries are namespaced by source.
  const base = [String(username || "").trim().toLowerCase(),
          months == null ? "all" : String(months), tz].join("|");
  return normalizeSource(source) === "lichess" ? `lichess|${base}` : base;
}
export function loadAnalyses(storage) {
  const data = readVersioned(storage, STORAGE_KEYS.analyses, null);
  if (!data || typeof data.entries !== "object" || !data.entries) return {};
  // Drop malformed entries rather than trusting them. Entries saved
  // before v0.10 have no source: they are Chess.com by construction.
  return Object.fromEntries(Object.entries(data.entries)
    .filter(([, e]) =>
      e && typeof e.savedAt === "string" && e.summary?.sections?.overall?.[0])
    .map(([key, e]) => [key, { ...e, source: normalizeSource(e.source) }]));
}
export function latestAnalysis(storage) {
  const entries = Object.values(loadAnalyses(storage));
  if (!entries.length) return null;
  return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0];
}
function pruneAnalyses(entries, keepKey) {
  const sorted = Object.entries(entries)
    .sort((a, b) => b[1].savedAt.localeCompare(a[1].savedAt));
  const kept = {};
  let bytes = 0;
  for (const [key, entry] of sorted) {
    const size = JSON.stringify(entry).length;
    if (Object.keys(kept).length >= MAX_SAVED_ANALYSES && key !== keepKey) continue;
    if (bytes + size > MAX_ANALYSES_BYTES && key !== keepKey &&
        Object.keys(kept).length) continue;
    kept[key] = entry;
    bytes += size;
  }
  return kept;
}
export function saveAnalysis(storage, entry) {
  const key = analysisKey(entry.username, entry.months, entry.tz,
                          entry.source);
  const entries = loadAnalyses(storage);
  const existing = entries[key];
  const stored = { ...entry };
  if (existing && existing.savedAt !== entry.savedAt) {
    stored.previousSummary = existing.summary;
    stored.previousSavedAt = existing.savedAt;
    stored.previousCoach = existing.coach || null;
    stored.previousPlan = existing.plan || null;
    stored.previousArchetype = existing.archetype
      ? { primary: existing.archetype.primary,
          axes: existing.archetype.axes } : null;
  }
  entries[key] = stored;
  let toWrite = pruneAnalyses(entries, key);
  // Quota: prune oldest entries one at a time and retry; never throw.
  for (;;) {
    try {
      storageSet(storage, STORAGE_KEYS.analyses,
        JSON.stringify({ version: STORAGE_VERSION, entries: toWrite }));
      return { ok: true, key, entry: stored, kept: Object.keys(toWrite).length };
    } catch {
      const others = Object.keys(toWrite).filter((k) => k !== key)
        .sort((a, b) => toWrite[a].savedAt.localeCompare(toWrite[b].savedAt));
      if (!others.length) return { ok: false, key, entry: stored, kept: 0 };
      delete toWrite[others[0]];
    }
  }
}
export function removeAnalysis(storage, username, months, tz,
                               source = "chesscom") {
  const entries = loadAnalyses(storage);
  delete entries[analysisKey(username, months, tz, source)];
  try {
    if (Object.keys(entries).length) {
      storageSet(storage, STORAGE_KEYS.analyses,
        JSON.stringify({ version: STORAGE_VERSION, entries }));
    } else storageRemove(storage, STORAGE_KEYS.analyses);
    return true;
  } catch { return false; }
}

export function loadDrillProgress(storage) {
  const data = readVersioned(storage, STORAGE_KEYS.drills, null);
  if (!data) return null;
  const index = Math.min(Math.max(0, data.index | 0), STARTER_DRILLS.length - 1);
  return { index, score: Math.max(0, data.score | 0),
           finished: Boolean(data.finished), answered: Boolean(data.answered),
           bestScore: Math.max(0, data.bestScore | 0),
           completedCount: Math.max(0, data.completedCount | 0),
           lastPlayed: data.lastPlayed || null };
}
export function saveDrillProgress(storage, progress) {
  try {
    storageSet(storage, STORAGE_KEYS.drills, JSON.stringify({
      version: STORAGE_VERSION, ...progress,
      lastPlayed: new Date().toISOString(),
    }));
    return true;
  } catch { return false; }
}

export function forgetAllData(storage) {
  let removed = 0;
  for (const key of allStorageKeys(storage)) {
    if (key.startsWith("blunder-atlas:") ||
        key.startsWith(STORAGE_KEYS.weekPrefix)) {
      storageRemove(storage, key);
      removed += 1;
    }
  }
  return removed;
}
export function exportSavedState(storage) {
  const week = {};
  for (const key of allStorageKeys(storage)) {
    if (key.startsWith(STORAGE_KEYS.weekPrefix)) {
      try { week[key.slice(STORAGE_KEYS.weekPrefix.length)] =
        JSON.parse(storageGet(storage, key) || "{}"); } catch { /* skip */ }
    }
  }
  return {
    kind: "blunder-atlas-browser-state", version: STORAGE_VERSION,
    exportedAt: new Date().toISOString(),
    prefs: loadPrefs(storage), analyses: loadAnalyses(storage),
    drills: loadDrillProgress(storage), week,
  };
}
export function importSavedState(storage, data) {
  if (!data || data.kind !== "blunder-atlas-browser-state" ||
      data.version !== STORAGE_VERSION) {
    throw new Error("That file is not a Blunder Atlas saved-state export (or is from an incompatible version).");
  }
  if (data.prefs) savePrefs(storage, data.prefs);
  const entries = pruneAnalyses(
    Object.fromEntries(Object.entries(data.analyses || {}).filter(([, e]) =>
      e && typeof e.savedAt === "string" && e.summary?.sections?.overall?.[0])),
    null);
  try {
    storageSet(storage, STORAGE_KEYS.analyses,
      JSON.stringify({ version: STORAGE_VERSION, entries }));
  } catch { throw new Error("Saved state is too large for this browser's storage."); }
  if (data.drills) saveDrillProgress(storage, data.drills);
  for (const [user, checks] of Object.entries(data.week || {})) {
    try { storageSet(storage, STORAGE_KEYS.weekPrefix + user,
      JSON.stringify(checks)); } catch { /* best effort */ }
  }
  return { analyses: Object.keys(entries).length };
}

function bestWindow(summary) {
  const rows = (summary?.sections?.by_daypart_vs_expected || [])
    .filter((r) => r.n >= 100 && r.residual_pp != null);
  return rows.length
    ? rows.reduce((a, b) => (b.residual_pp > a.residual_pp ? b : a)) : null;
}
function leakingOpening(summary) {
  const rows = (summary?.sections?.by_opening || []).filter(
    (r) => r.n >= 30 && !isPlaceholderOpening(r.label) &&
      (r.score_pct < 50 || (r.residual_pp ?? 0) <= -5));
  if (!rows.length) return null;
  const deficit = (r) => Math.max(50 - r.score_pct, -(r.residual_pp ?? 0));
  return rows.reduce((a, b) =>
    (b.n * deficit(b) > a.n * deficit(a) ? b : a));
}
export function progressDelta(previous, current, context = {}) {
  if (!previous?.sections?.overall?.[0] || !current?.sections?.overall?.[0]) {
    return null;
  }
  const lines = [];
  const p0 = previous.sections.overall[0], c0 = current.sections.overall[0];
  const dPoints = round1(c0.score_pct - p0.score_pct);
  lines.push(`Points scored ${p0.score_pct.toFixed(1)} → ${c0.score_pct.toFixed(1)} per 100 games (${dPoints >= 0 ? "+" : ""}${dPoints.toFixed(1)}), based on ${c0.n.toLocaleString("en-US")} games now vs ${p0.n.toLocaleString("en-US")} then.`);
  const pb = bestWindow(previous), cb = bestWindow(current);
  if (pb && cb) {
    const label = cb.residual_pp >= 0 ? "best window" : "least tough window";
    lines.push(pb.label === cb.label
      ? `Your ${label} is still ${cb.label} (${cb.residual_pp >= 0 ? "+" : ""}${cb.residual_pp.toFixed(1)} vs expected, was ${pb.residual_pp >= 0 ? "+" : ""}${pb.residual_pp.toFixed(1)}).`
      : `Your ${label} moved from ${pb.label} to ${cb.label} (${cb.residual_pp >= 0 ? "+" : ""}${cb.residual_pp.toFixed(1)} vs expected).`);
  }
  // Previous focus: is the named leak shrinking? (v0.13 progress v2)
  const prevFocus = context.previousFocus ||
    focusCandidates(previous)[0] || null;
  const currCandidates = focusCandidates(current);
  if (prevFocus) {
    const now = currCandidates.find((c) =>
      c.category === prevFocus.category && c.key === prevFocus.key);
    if (!now) {
      lines.push(`Previous focus (${prevFocus.label}) no longer clears the leak threshold — resolved or shrunk below naming size. 🎉`);
    } else {
      const dImpact = round1(now.impact - (prevFocus.impact ?? now.impact));
      lines.push(`Previous focus (${prevFocus.label}): about ${(prevFocus.impact ?? 0).toFixed(1)} → ${now.impact.toFixed(1)} points at stake (${dImpact <= 0 ? "shrinking" : "growing"}), based on ${now.n.toLocaleString("en-US")} games in that slice now.`);
    }
  }
  // Emerging leak: a top candidate that was not one before.
  const prevKeys = new Set(focusCandidates(previous)
    .map((c) => `${c.category}|${c.key}`));
  const emerging = currCandidates.find((c) =>
    !prevKeys.has(`${c.category}|${c.key}`) &&
    !(prevFocus && c.category === prevFocus.category &&
      c.key === prevFocus.key));
  if (emerging) {
    lines.push(`New leak emerging: ${emerging.label} (about ${emerging.impact.toFixed(1)} points at stake, based on ${emerging.n.toLocaleString("en-US")} games) — it was not a named leak last time.`);
  }
  // Plan target hit/miss.
  const target = context.previousTarget;
  if (target?.name) {
    const row = (current.sections.by_opening || [])
      .find((r) => r.label === target.name);
    if (row) {
      lines.push(row.score_pct >= target.goal
        ? `Target hit: ${target.name} ${target.from.toFixed(1)} → ${row.score_pct.toFixed(1)} points per 100 games (goal ${target.goal.toFixed(1)}, based on ${row.n.toLocaleString("en-US")} games). 🎉`
        : `Target check: ${target.name} ${target.from.toFixed(1)} → ${row.score_pct.toFixed(1)} points per 100 games (goal ${target.goal.toFixed(1)}, based on ${row.n.toLocaleString("en-US")} games) — not there yet, keep the repair.`);
    }
  }
  // Archetype axis movement.
  const pa = context.previousAxes, ca = context.currentAxes;
  if (pa && ca) {
    let mover = null;
    for (const k of Object.keys(AXIS_LABELS)) {
      const a = pa[k]?.score, b = ca[k]?.score;
      if (a == null || b == null) continue;
      if (!mover || Math.abs(b - a) > Math.abs(mover.delta)) {
        mover = { label: AXIS_LABELS[k], from: a, to: b, delta: b - a };
      }
    }
    if (mover && Math.abs(mover.delta) >= 3) {
      lines.push(`Warrior shift: ${mover.label} ${mover.from} → ${mover.to} (${mover.delta > 0 ? "+" : ""}${mover.delta}) — your fighting style is moving.`);
    }
  }
  // Strength retained/lost.
  const prevStrengths = context.previousStrengths || [];
  const currStrengths = context.currentStrengths ||
    coachSummary(current).strengths.map((x) => x.title);
  const retained = prevStrengths.filter((x) => currStrengths.includes(x));
  const lost = prevStrengths.filter((x) => !currStrengths.includes(x));
  if (retained.length) {
    lines.push(`Strength retained: ${retained.join("; ")}.`);
  }
  if (lost.length) {
    lines.push(`No longer clearing the strength bar: ${lost.join("; ")} — worth a look, not a verdict.`);
  }
  const pl = leakingOpening(previous), cl = leakingOpening(current);
  if (pl && cl) {
    lines.push(pl.label === cl.label
      ? `${cl.label} is still the opening to repair: ${pl.score_pct.toFixed(1)} → ${cl.score_pct.toFixed(1)} points per 100 games.`
      : `The opening to repair changed from ${pl.label} (${pl.score_pct.toFixed(1)}) to ${cl.label} (${cl.score_pct.toFixed(1)} points per 100 games).`);
  }
  const newGames = Math.max(0, c0.n - p0.n);
  return { lines,
    note: "Periods overlap (same window re-run), so treat this as a gentle trend, not a before/after experiment" +
      (newGames ? `; roughly ${newGames.toLocaleString("en-US")} more games are in the window than last time.` : ".") };
}
export function savedAnalysisStatus(entry, now = new Date()) {
  if (!entry?.savedAt) return { stale: false, retestDue: false, ageDays: null };
  const ageDays = Math.floor((now - new Date(entry.savedAt)) / 86400000);
  const retest = entry.coach?.retestDate;
  return { ageDays, stale: ageDays > 7,
           retestDue: Boolean(retest && retest <= now.toISOString().slice(0, 10)) };
}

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


/* Lichess fetch (v0.10): one serial NDJSON stream request. Anonymous
   export is throttled by Lichess (about 20 games/second), so the cap
   keeps a first review snappy; the cap is reported, never silent. */
export async function fetchLichessGames(
  username,
  months = 12,
  { onProgress = () => {}, fetchImpl = (...args) => fetch(...args),
    now = new Date(), maxGames = MAX_LICHESS_GAMES } = {}
) {
  const user = String(username).trim().toLowerCase();
  const params = new URLSearchParams({
    rated: "true",
    perfType: "bullet,blitz,rapid,classical",
    clocks: "true", opening: "true", evals: "true",
    accuracy: "true", pgnInJson: "true",
    max: String(maxGames),
    until: String(now.getTime()),
  });
  if (months != null) {
    const since = new Date(now);
    since.setMonth(since.getMonth() - months);
    params.set("since", String(since.getTime()));
  }
  onProgress({ phase: "lichess", current: 0, total: 0,
    label: `Fetching Lichess games for ${username}…` });
  let resp;
  try {
    resp = await fetchImpl(
      `${LICHESS_API_BASE}/games/user/${encodeURIComponent(user)}?${params}`,
      { headers: { Accept: "application/x-ndjson" } });
  } catch {
    throw new DemoError("network",
      "Could not reach the Lichess API from your browser. Check your " +
      "connection and retry; the local app (blunder-atlas serve) " +
      "does not depend on CORS.");
  }
  if (resp.status === 404) {
    throw new DemoError("unknown-user",
      `No Lichess player named '${username}' found.`);
  }
  if (resp.status === 429) {
    throw new DemoError("rate-limited",
      "Lichess rate-limited the request (429). Wait a minute and retry.");
  }
  if (!resp.ok) {
    throw new DemoError("upstream",
      `Lichess API request failed (${resp.status}). Try again shortly.`);
  }
  const text = await resp.text();
  const { games, skipped } = parseLichessNdjson(text, username);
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
    throw new DemoError("no-games",
      `No rated bullet/blitz/rapid/classical games found for ` +
      `'${username}' on Lichess in that period.`);
  }
  return { games: unique, skipped,
           capped: unique.length >= maxGames, cap: maxGames };
}

export async function fetchGamesForSource(source, username, months, opts = {}) {
  return normalizeSource(source) === "lichess"
    ? fetchLichessGames(username, months, opts)
    : fetchUserGames(username, months, opts);
}

/* ------------------------------------------------------------------ */
/* Dashboard section navigation (v0.12): sticky rail on desktop,     */
/* sticky chip bar on mobile, scrollspy via IntersectionObserver.    */
/* Order matches render(): coach, warrior, personality, drills,      */
/* repairs, week, numbers. ("Our deal" sits between week and         */
/* numbers without its own entry — week stays lit through it.)       */
/* ------------------------------------------------------------------ */
export const DASHBOARD_SECTIONS = [
  { id: "section-coach", label: "Coach", icon: "💬" },
  { id: "section-warrior", label: "Warrior", icon: "⚔️" },
  { id: "section-personality", label: "Personality", icon: "🎉" },
  { id: "section-drills", label: "Drills", icon: "🎯" },
  { id: "section-repairs", label: "Repairs", icon: "♟" },
  { id: "section-week", label: "Your week", icon: "📅" },
  { id: "section-numbers", label: "Numbers", icon: "🔢" },
];

/* First visible section in dashboard order wins; when none is in
   the activation band (fast scroll, gap between cards) keep the
   previous highlight rather than flickering to nothing. */
export function pickActiveSectionId(visibleIds, previousId = null,
                                    sections = DASHBOARD_SECTIONS) {
  const visible = visibleIds instanceof Set
    ? visibleIds : new Set(visibleIds || []);
  for (const s of sections) {
    if (visible.has(s.id)) return s.id;
  }
  return previousId || null;
}

export function sectionNavHtml(activeId = DASHBOARD_SECTIONS[0].id,
                               availableIds = null) {
  const available = availableIds ? new Set(availableIds) : null;
  const links = DASHBOARD_SECTIONS
    .filter((s) => !available || available.has(s.id))
    .map((s) => `<a href="#${s.id}" data-section-link="${s.id}"` +
      (s.id === activeId
        ? ` class="active" aria-current="true"` : "") +
      `><span aria-hidden="true">${s.icon}</span>${s.label}</a>`)
    .join("");
  return `<nav id="section-nav" class="section-nav" ` +
    `aria-label="Dashboard sections" data-active="${activeId}">${links}</nav>`;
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
    return `<div class="table-scroll"><table>${head}${body}</table></div>`;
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


  function principlesHtml(principles) {
    const chosen = principles
      ? [principles.primary, ...(principles.supporting || [])].filter(Boolean)
      : [];
    if (!chosen.length) {
      return principles?.note
        ? `<p class="note">${esc(principles.note)}</p>` : "";
    }
    const items = chosen.map((item) => `<li><b>${item.role === "primary" ? "Start here" : "Also train"}: ${esc(item.name)}.</b>
      <i>${esc(item.question)}</i> ${esc(item.why)}</li>`).join("");
    return `<h3 class="principles-h">🧭 Thinking principles for your game</h3>
      <ul class="principles">${items}</ul>
      <p class="note">${esc(principles.attribution)}</p>`;
  }
  function coachCard(summary, principles = null, engine = null) {
    const c = coachSummary(summary);
    const chosenPrinciples = principles || selectPrinciples(summary);
    const strengths = c.strengths.length
      ? `<div class="strength-grid">` + c.strengths.map((x) =>
          `<div class="strength-chip"><b>✓ ${esc(x.title)}</b><span>${esc(x.evidence)}</span></div>`).join("") + "</div>"
      : `<p>Play a few more games and your strengths will show up here with the numbers that earned them.</p>`;
    const focus = c.focus
      ? `<div class="focus-box"><h3>${esc(c.focus.title)}</h3><p>${esc(c.focus.evidence)}</p><p>${esc(c.focus.action)}</p></div>`
      : "";
    const engineBox = engine ? `<div class="focus-box engine-box">
      <h3>♟ Engine snapshot (Lichess analysis)</h3>
      <p>${esc(engine.label)}. Average move quality ` +
      `${engine.acpl.toFixed(0)} (lower is better), ` +
      `${engine.blunders_per_100.toFixed(1)} blunders and ` +
      `${engine.mistakes_per_100.toFixed(1)} mistakes per 100 of your ` +
      `moves, based on ${fmt(engine.player_moves)} moves. ` +
      `By phase: opening ${engine.phases.opening.blunders_per_100 ?? "—"}, ` +
      `middlegame ${engine.phases.middlegame.blunders_per_100 ?? "—"}, ` +
      `endgame (move 35+) ${engine.phases.endgame.blunders_per_100 ?? "—"} ` +
      `blunders per 100 moves (a blunder drops your winning chances ` +
      `by 20+ points). This is the bonus Lichess gives us: ` +
      `real engine numbers right in the browser, no local Stockfish ` +
      `needed. It only covers games analyzed on Lichess, so treat it ` +
      `as a snapshot of those, not every game.</p></div>` : "";
    return `<article class="card coach dash-section" id="section-coach" tabindex="-1"><p class="coach-eyebrow">💬 From your coach</p>
      <h2>${esc(c.headline)}</h2>
      <h3 class="strengths-h">What's already working</h3>${strengths}${focus}${engineBox}${principlesHtml(chosenPrinciples)}</article>`;
  }

  function weekKey(summary) {
    const user = String(summary.player || "").toLowerCase();
    return normalizeSource(summary.source) === "lichess"
      ? `blunder-atlas-week:lichess:${user}`
      : `blunder-atlas-week:${user}`;
  }
  function weekCard(summary, repairs, principles = null) {
    const actions = weeklyActions(summary, repairs, principles);
    const key = weekKey(summary);
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch { saved = {}; }
    const items = actions.map((a) => `
      <li><label class="week-item">
        <input type="checkbox" data-week-action="${esc(a.id)}" ${saved[a.id] ? "checked" : ""}>
        <span><b>${esc(a.text)}</b><small>${esc(a.why)}</small></span>
      </label></li>`).join("");
    const done = actions.filter((a) => saved[a.id]).length;
    return `<article class="card week dash-section" id="section-week" tabindex="-1"><h2>📅 Your week</h2>
      <p class="note">Small, concrete, checkable. Tick them off — this
      browser remembers for ${esc(summary.player)}.</p>
      <p class="week-progress" id="week-progress">${done} of ${actions.length} done</p>
      <ul class="week-list">${items}</ul></article>`;
  }

  function openingRepairCards(repairs) {
    if (!repairs.length) {
      return `<article class="card dash-section" id="section-repairs" tabindex="-1"><h2>♟ Opening repairs</h2>
        <p>No opening with enough games is clearly leaking right now.
        Keep trusting your repertoire and spend the week on the
        pre-move check instead.</p></article>`;
    }
    const cards = repairs.map((r) => `<article class="card repair">
      <h3>${esc(r.name)}</h3>
      <p class="repair-score">${r.pointsPer100.toFixed(1)} points per 100 games</p>
      <p>${esc(r.whatIsHappening)}</p>
      ${r.specific ? `<p class="specific-repair"><b>From your own games:</b>
        ${esc(r.specific.text)}</p>` : ""}
      <p><b>One repair idea:</b> ${esc(r.advice)}</p>
      ${r.sampleGames.length ? `<p class="sample-links">Start with these losses: ` +
        r.sampleGames.map((url, i) =>
          `<a href="${esc(url)}" target="_blank" rel="noopener">game ${i + 1}</a>`).join(" · ") + "</p>" : ""}
      </article>`).join("");
    return `<section class="repairs dash-section" id="section-repairs" tabindex="-1"><h2 class="section-title">♟ Opening repairs</h2>
      <p class="section-note">Not a new repertoire — one idea per line,
      from your own losses.</p><div class="repair-grid">${cards}</div></section>`;
  }

  const PIECE_GLYPHS = { K:"♔", Q:"♕", R:"♖", B:"♗", N:"♘", P:"♙",
                         k:"♚", q:"♛", r:"♜", b:"♝", n:"♞", p:"♟" };
  const savedDrills = loadDrillProgress(localStorage);
  let drillPack = STARTER_DRILLS;
  let drillState = savedDrills
      ? { index: savedDrills.index, score: savedDrills.score,
          answered: Boolean(savedDrills.answered), finished: savedDrills.finished }
      : { index: 0, score: 0, answered: false, finished: false };
  function boardHtml(fen) {
    const { rows, turn } = boardSquares(fen);
    const ranks = turn === "b" ? [...rows].reverse() : rows;
    let html = `<div class="board" role="img" aria-label="Chess position, ${turn === "b" ? "Black" : "White"} to move">`;
    ranks.forEach((row, ri) => {
      const rankNum = turn === "b" ? ri + 1 : 8 - ri;
      const files = turn === "b" ? [...row].reverse() : row;
      files.forEach((piece, fi) => {
        const fileIdx = turn === "b" ? 7 - fi : fi;
        const dark = (fileIdx + rankNum) % 2 === 0;
        const coord = (fi === 0 ? `<span class="coord rank">${rankNum}</span>` : "") +
          (ri === 7 ? `<span class="coord file">${"abcdefgh"[fileIdx]}</span>` : "");
        html += `<div class="square ${dark ? "dark" : "light"}">${coord}` +
          (piece ? `<span class="piece ${piece === piece.toUpperCase() ? "white-piece" : "black-piece"}">${PIECE_GLYPHS[piece]}</span>` : "") +
          "</div>";
      });
    });
    return html + "</div>";
  }
  function drillCard() {
    const d = drillPack[drillState.index];
    if (drillState.finished) {
      return `<article class="card drills"><h2>🎯 Starter drills</h2>
        <p class="drill-done">Pack complete — ${drillState.score} of
        ${drillPack.length}. No shame in the misses; they are
        exactly the reps that build the check.</p>
        <button type="button" id="drill-restart">Run it again</button></article>`;
    }
    return `<article class="card drills"><h2>🎯 Starter drills — stop the tactic before it lands</h2>
      <p class="note">Eight defensive positions: hanging pieces and
      forks. Before you answer, run the check: <b>what is en prise,
      and what forks exist after my move?</b></p>
      <p class="drill-meta">Drill ${drillState.index + 1} of ${drillPack.length}
        · ${esc(d.motif)} · score ${drillState.score}</p>
      <div class="drill-layout"><div>${boardHtml(d.fen)}</div>
      <div class="drill-side"><p class="drill-prompt">${esc(d.prompt)}</p>
      <label for="drill-guess">Your move (SAN like Bxd4, or UCI like c5d4)</label>
      <div class="drill-controls">
        <input id="drill-guess" type="text" autocomplete="off"
          autocapitalize="none" spellcheck="false" placeholder="e.g. Bxd4">
        <button type="button" id="drill-check">Check</button>
        <button type="button" id="drill-reveal" class="secondary">Reveal</button>
      </div>
      <p id="drill-feedback" class="drill-feedback" aria-live="polite">${drillState.answered ? "Welcome back — you already answered this one. Tap Next when ready." : ""}</p>
      <button type="button" id="drill-next" class="secondary ${drillState.answered ? "" : "hidden"}">Next drill →</button>
      </div></div>
      <p class="note">These are starter drills. Drills built from
      <em>your own</em> missed and allowed tactics need engine
      analysis — today that runs in the local app
      (<code>blunder-atlas engine --motifs --drills reports/drills.html</code>);
      browser Stockfish is the next phase, so they can live right here.</p>
      </article>`;
  }
  function persistDrills() {
    const prev = loadDrillProgress(localStorage) || {};
    saveDrillProgress(localStorage, {
      ...drillState,
      bestScore: Math.max(prev.bestScore || 0, drillState.score),
      completedCount: prev.completedCount || 0,
    });
  }
  function wireDrills() {
    const d = drillPack[drillState.index];
    const feedback = $("drill-feedback");
    const finish = (correct, revealed) => {
      if (drillState.answered) return;
      drillState.answered = true;
      if (correct) drillState.score += 1;
      persistDrills();
      feedback.innerHTML = (correct
        ? `<b class="pos">✓ Exactly.</b> `
        : revealed ? `<b>Here's the idea.</b> `
        : `<b>Not quite — no shame, this is the rep.</b> `) +
        esc(d.explanation) +
        ` <span class="drill-answer">Accepted: ${d.accepted.map(([san]) => esc(san)).join(", ")}.</span>`;
      $("drill-next").classList.remove("hidden");
      $("drill-next").textContent =
        drillState.index === drillPack.length - 1 ? "Finish pack →" : "Next drill →";
    };
    $("drill-check")?.addEventListener("click", () => {
      const guess = $("drill-guess").value;
      if (!guess.trim()) { feedback.textContent = "Type a move first — SAN like Bxd4, or UCI like c5d4."; return; }
      finish(checkDrillAnswer(d, guess), false);
    });
    $("drill-guess")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); $("drill-check").click(); }
    });
    $("drill-reveal")?.addEventListener("click", () => finish(false, true));
    $("drill-next")?.addEventListener("click", () => {
      if (drillState.index === drillPack.length - 1) drillState.finished = true;
      else drillState.index += 1;
      drillState.answered = false;
      if (drillState.finished) {
        const prev = loadDrillProgress(localStorage) || {};
        saveDrillProgress(localStorage, { ...drillState,
          bestScore: Math.max(prev.bestScore || 0, drillState.score),
          completedCount: (prev.completedCount || 0) + 1 });
      } else persistDrills();
      $("drills-slot").innerHTML = drillCard();
      wireDrills();
    });
    $("drill-restart")?.addEventListener("click", () => {
      drillState = { index: 0, score: 0, answered: false, finished: false };
      persistDrills();
      $("drills-slot").innerHTML = drillCard();
      wireDrills();
    });
  }

  function funCard(funStats) {
    if (!funStats?.cards?.length) {
      return `<article class="card fun dash-section" id="section-personality" tabindex="-1"><h2>🎉 Your piece personality</h2>
        <p>Refresh your review and this fills with the joyful layer:
        your workhorse piece, the one you give away most, your rescue
        piece, queen adventures and king walks — from your own games.</p></article>`;
    }
    const cards = funStats.cards.map((c) => `<div class="fun-chip">
      <b>${esc(c.headline)}</b><span>${esc(c.detail)}</span></div>`).join("");
    return `<article class="card fun dash-section" id="section-personality" tabindex="-1"><h2>🎉 Your piece personality</h2>
      <p class="note">The joyful layer — which pieces you love, lose,
      protect and win with. Smile, then run the en-prise check for the
      one you give away.</p>
      <div class="fun-grid">${cards}</div>
      ${funStats.piece_coaching_tip ? `<p class="note">♟ <b>Piece coaching:</b> ${esc(funStats.piece_coaching_tip.headline)} — ${esc(funStats.piece_coaching_tip.detail)}</p>` : ""}
      <p class="note">Based on ${fmt(funStats.games_parsed)} games with
      readable scoresheets${funStats.games_skipped ? ` (${fmt(funStats.games_skipped)} skipped)` : ""}.</p>
      <button type="button" id="fun-share" class="secondary">Copy my piece personality</button>
      <p id="fun-share-status" class="note" aria-live="polite"></p></article>`;
  }
  function wireFunShare(funStats, archetype = null, username = null, source = "chesscom") {
    $("fun-share")?.addEventListener("click", async () => {
      const text = archetype
        ? personalityShareText(archetype, funStats, username, source)
        : funStats?.share_text || "";
      try {
        await navigator.clipboard.writeText(text);
        $("fun-share-status").textContent = "Copied — paste it anywhere.";
      } catch {
        $("fun-share-status").textContent = text;
      }
    });
  }

  function shareCardSection(archetype, funStats, username,
                            compareVs = null, source = "chesscom") {
    if (!archetype?.primary) return "";
    const primary = archetype.primary;
    const secondary = archetype.secondary;
    const bars = Object.keys(AXIS_LABELS)
      .filter((k) => archetype.axes?.[k]?.score != null)
      .map((k) => {
        const axis = archetype.axes[k];
        const evidence = (axis.evidence || []).join("; ");
        return `<div class="axis-row">
          <span class="axis-label">${esc(axis.label)}</span>
          <span class="axis-track" role="img"
            aria-label="${esc(axis.label)} ${axis.score} of 100">
            <i style="width:${axis.score}%"></i></span>
          <b>${axis.score}</b></div>
          ${evidence ? `<p class="note axis-evidence">${esc(evidence)}.</p>` : ""}`;
      }).join("");
    const confNote = archetype.confidence === "forming"
      ? "Still forming — more games will sharpen this."
      : archetype.confidence === "provisional"
        ? "Provisional — based on under 100 games." : "";
    const compareNote = compareVs &&
        compareVs.toLowerCase() !== String(username || "").toLowerCase()
      ? `<p class="compare-note">⚔️ Comparing with <b>${esc(compareVs)}</b>:
         send them your card and ask for theirs — axes side by side
         is where the fun is.</p>` : "";
    return `<article class="card archetype dash-section" id="section-warrior" tabindex="-1">
      <p class="coach-eyebrow">⚔️ Your warrior personality</p>
      <h2>${esc(primary.glyph)} ${esc(primary.title)}</h2>
      ${secondary ? `<p class="streak">with a streak of
        <b>${esc(secondary.title)}</b></p>` : ""}
      <p class="archetype-tagline">${esc(primary.tagline)}</p>
      <p>${esc(primary.description)}</p>
      ${secondary ? `<p class="note">${esc(secondary.description)}</p>` : ""}
      <div class="axis-bars">${bars}</div>
      <p class="note">Basis: ${esc(archetype.basis)}. Axes are 0–100
      fighting-style measures, not a ranking of worth. ${esc(confNote)}</p>
      ${compareNote}
      <div class="share-preview">
        <canvas id="share-canvas" width="${SHARE_CARD_WIDTH}"
          height="${SHARE_CARD_HEIGHT}" role="img"
          aria-label="Shareable warrior personality card for ${esc(username || "you")}"></canvas>
      </div>
      <div class="compare-link-row">
        <label for="compare-link">Compare link</label>
        <input id="compare-link" type="text" readonly
          value="${esc(compareLink(username, source))}"
          aria-label="Compare link to copy and send to a friend">
        <button type="button" id="copy-compare-link" class="secondary">Copy compare link</button>
      </div>
      <div class="share-actions">
        <button type="button" id="share-card">Share my card</button>
        <button type="button" id="copy-card-image" class="secondary">Copy card image</button>
        <button type="button" id="download-card" class="secondary">Download PNG</button>
        <button type="button" id="copy-personality" class="secondary">Copy share text</button>
      </div>
      <p id="share-status" class="note" aria-live="polite"></p>
    </article>`;
  }

  function shareCardBlob(canvas) {
    return new Promise((resolve) => {
      if (!canvas?.toBlob) { resolve(null); return; }
      canvas.toBlob((blob) => resolve(blob), "image/png");
    });
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function wireShareCard(archetype, funStats, username, source = "chesscom") {
    const canvas = $("share-canvas");
    if (!canvas || !archetype?.primary) return;
    try { drawShareCard(canvas, archetype, funStats, username, source); }
    catch { /* preview is decorative; buttons report failures */ }
    const status = $("share-status");
    const text = personalityShareText(archetype, funStats, username, source);
    const link = compareLink(username, source);
    const filename = `blunder-atlas-${String(username || "warrior")
      .replace(/[^A-Za-z0-9_-]/g, "") || "warrior"}-personality.png`;
    const copyImageBtn = $("copy-card-image");
    if (copyImageBtn) {
      const canCopy = canCopyPngToClipboard();
      copyImageBtn.textContent = copyCardImageLabel(canCopy);
      copyImageBtn.title = canCopy
        ? "Copy the PNG so you can paste it into WhatsApp Web, LinkedIn, etc."
        : "This browser can't copy PNGs to the clipboard, so this downloads the PNG instead.";
    }
    /* Returns true when the PNG is on the clipboard, ready to paste.
       Starts the clipboard write before awaiting the blob so the
       click's user activation is still valid. Falls back to a
       download (with an explanatory status) when unsupported. */
    async function copyCardImageOrDownload() {
      const blobPromise = shareCardBlob(canvas);
      if (await copyPngBlobToClipboard(blobPromise)) {
        status.textContent =
          "Card image copied — paste it into WhatsApp Web, LinkedIn, or anywhere (Ctrl/Cmd+V).";
        return true;
      }
      const blob = await blobPromise;
      if (blob) {
        downloadBlob(blob, filename);
        status.textContent =
          "This browser can't copy the card image, so the PNG downloaded instead — attach it where you want to post.";
      } else {
        status.textContent =
          "PNG isn't available in this browser; copy the share text instead.";
      }
      return false;
    }
    $("share-card")?.addEventListener("click", async () => {
      /* Probe file-share support synchronously with a dummy file so
         the desktop copy path still runs inside the click gesture. */
      const probe = typeof File !== "undefined"
        ? new File([], filename, { type: "image/png" }) : null;
      if (!canShareCardFile(navigator, probe)) {
        await copyCardImageOrDownload();
        return;
      }
      const blob = await shareCardBlob(canvas);
      const file = blob && typeof File !== "undefined"
        ? new File([blob], filename, { type: "image/png" }) : null;
      if (canShareCardFile(navigator, file)) {
        try {
          await navigator.share({ files: [file], text,
            title: "My Blunder Atlas warrior personality" });
          status.textContent = "Shared — now ask them for theirs.";
          return;
        } catch (err) {
          if (err?.name === "AbortError") {
            status.textContent =
              "No worries — the card is here when you're ready.";
            return;
          }
          /* fall through to copy/download below */
        }
      }
      /* Desktop without file sharing: a text-only share sheet would
         lose the card, so copy the image for pasting, else download. */
      await copyCardImageOrDownload();
    });
    copyImageBtn?.addEventListener("click", copyCardImageOrDownload);
    $("copy-compare-link")?.addEventListener("click", async (event) => {
      const btn = event.currentTarget;
      try {
        await navigator.clipboard.writeText(link);
        status.textContent = "Compare link copied — send it to a friend.";
        if (btn) {
          const original = btn.textContent;
          btn.textContent = "Copied ✓";
          setTimeout(() => { btn.textContent = original; }, 2000);
        }
      } catch {
        const input = $("compare-link");
        input?.focus();
        input?.select();
        status.textContent =
          `Copy didn't work here — the link is selected above, or copy it manually: ${link}`;
      }
    });
    $("compare-link")?.addEventListener("click", (event) => {
      event.currentTarget.select();
    });
    $("download-card")?.addEventListener("click", async () => {
      const blob = await shareCardBlob(canvas);
      if (blob) {
        downloadBlob(blob, filename);
        status.textContent = "PNG downloaded — post it anywhere.";
      } else status.textContent = "PNG isn't available in this browser; copy the share text instead.";
    });
    $("copy-personality")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = "Share text copied — paste it anywhere.";
      } catch { status.textContent = text; }
    });
  }

  function accountabilityCard(summary, repairs, planOverride = null) {
    const plan = planOverride || accountabilityPlan(summary, repairs);
    return `<article class="card accountability-card"><h2>🤝 Our deal</h2>
      <p>${esc(plan.text)}</p>
      <p class="note">Accountability is kind here: same measures,
      fresh games, and we celebrate what moved before we pick the
      next focus.</p></article>`;
  }

  function glossaryCard() {
    return `<article class="card glossary"><h3>How to read these numbers</h3>
      <p class="note">Plain words first; the technical name is there if you want it.</p><dl>` +
      GLOSSARY.map(([term, def]) => `<dt><b>${esc(term)}</b></dt><dd>${esc(def)}</dd>`).join("") +
      "</dl></article>";
  }

  /* Scrollspy + click navigation for the section rail/chip bar.
     Rebuilt on every render (fresh analysis or restored review);
     the previous observer is disconnected so stale sections from
     an earlier render never light the nav. */
  let sectionObserver = null;
  function reducedMotion() {
    return typeof matchMedia !== "undefined" &&
      matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  function setActiveSection(id, { scrollChip = true } = {}) {
    const nav = $("section-nav");
    if (!nav || !id) return;
    nav.dataset.active = id;
    let activeLink = null;
    nav.querySelectorAll("[data-section-link]").forEach((link) => {
      const on = link.dataset.sectionLink === id;
      link.classList.toggle("active", on);
      if (on) { link.setAttribute("aria-current", "true"); activeLink = link; }
      else link.removeAttribute("aria-current");
    });
    /* On mobile the chip bar scrolls horizontally; keep the active
       chip centred without moving the page itself. On desktop the
       rail doesn't overflow, so this is a no-op. */
    if (scrollChip && activeLink && nav.scrollWidth > nav.clientWidth) {
      nav.scrollTo({
        left: activeLink.offsetLeft -
          (nav.clientWidth - activeLink.offsetWidth) / 2,
        behavior: reducedMotion() ? "auto" : "smooth",
      });
    }
  }
  function wireSectionNav() {
    sectionObserver?.disconnect();
    sectionObserver = null;
    const nav = $("section-nav");
    if (!nav) return;
    nav.querySelectorAll("[data-section-link]").forEach((link) => {
      link.addEventListener("click", (event) => {
        event.preventDefault();
        const id = link.dataset.sectionLink;
        const target = $(id);
        if (!target) return;
        if (target.tagName === "DETAILS") target.open = true;
        setActiveSection(id);
        target.scrollIntoView({
          behavior: reducedMotion() ? "auto" : "smooth",
          block: "start",
        });
        try { history.replaceState(null, "", `#${id}`); } catch { /* file:// */ }
        target.focus?.({ preventScroll: true });
      });
    });
    setActiveSection("section-coach", { scrollChip: false });
    if (typeof IntersectionObserver === "undefined") return;
    const visible = new Set();
    sectionObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target.id);
        else visible.delete(entry.target.id);
      }
      const next = pickActiveSectionId(visible, nav.dataset.active);
      if (next && next !== nav.dataset.active) setActiveSection(next);
    }, { rootMargin: "-18% 0px -72% 0px", threshold: 0 });
    DASHBOARD_SECTIONS.forEach((s) => {
      const el = $(s.id);
      if (el) sectionObserver.observe(el);
    });
  }

  function render(summary, games = [], options = {}) {
    const s = summary.sections;
    const o = s.overall[0];
    const repairs = options.repairs || openingRepairs(games);
    const principles = options.principles || selectPrinciples(summary);
    const funStats = options.funStats ||
      (games.length ? computeFunStats(games) : null);
    const archetype = options.archetype ||
      (games.length ? archetypeForGames(games, summary, funStats)
                    : archetypeForSummary(summary, funStats));
    const engine = options.engine ||
      (games.length ? lichessEngineSummary(games) : null);
    const period = summary.months ? `last ${summary.months} months` : "all history";
    drillPack = orderStarterDrills(principles?.primary?.id,
      coachSummary(summary, engine).focus?.category);
    if (drillState.index >= drillPack.length) drillState.index = 0;
    const navSections = DASHBOARD_SECTIONS
      .filter((s) => s.id !== "section-warrior" || archetype?.primary)
      .map((s) => s.id);
    $("dashboard").innerHTML = `
      <div class="dash-layout">
      ${sectionNavHtml("section-coach", navSections)}
      <div class="dash-content">
      <div class="dash-head">
        <h2>${options.restored ? "Welcome back" : "Meet your coach"}, ${esc(summary.player)}</h2>
        <span class="meta">based on ${fmt(summary.games)} games · ${period} ·
          ${esc(sourceLabel(summary.source))}${summary.capped
            ? ` · newest ${fmt(summary.cap)} games (cap)` : ""} ·
          times in ${esc(summary.timezone)}</span>
      </div>
      ${options.deltaHtml || ""}
      ${coachCard(summary, principles, engine)}
      ${shareCardSection(archetype, funStats, summary.player,
                          options.compareVs || compareVs, summary.source)}
      ${funCard(funStats)}
      <div id="section-drills" class="dash-section" tabindex="-1"><div id="drills-slot">${drillCard()}</div></div>
      ${openingRepairCards(repairs)}
      ${weekCard(summary, repairs, principles)}
      ${accountabilityCard(summary, repairs, options.plan || null)}
      <details class="numbers dash-section" id="section-numbers" tabindex="-1">
        <summary>See the numbers behind this</summary>
        <p class="note">Every table the coach read, in plain language.
        Patterns are correlations, not causes. ⚠ means based on few
        games — a hint, not a verdict.</p>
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
            games vs what the ratings predicted, by time of day.</p>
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
            ${openingsCard(s.by_opening)}</article>
          <article class="card"><h3>White, Black, and formats</h3>
            ${bucketTable(s.by_color)}${bucketTable(s.by_time_class)}
            <h3 style="margin-top:1rem">Stronger and weaker opponents</h3>
            ${bucketTable(s.by_opponent_rating)}</article>
        </div>
        <div class="grid2">
          <article class="card"><h3>🔥 Steadiness &amp; sessions</h3>
            <p class="note"><b>What this means:</b> how you score
            after a loss, and deep into a sitting.</p>
            ${bucketTable(s.after_previous)}
            ${bucketTable(s.by_session_position)}</article>
          <article class="card"><h3>How games end</h3>
            ${bucketTable(s.by_termination)}
            <h3 style="margin-top:1rem">Time of day within each format</h3>
            ${bucketTable(s.by_daypart_time_class, { residual: true })}</article>
        </div>
        ${glossaryCard()}
      </details>
      </div>
      </div>`;
    $("dashboard").classList.remove("hidden");
    $("empty").classList.add("hidden");
    wireSectionNav();
    wireDrills();
    wireFunShare(funStats, archetype, summary.player, summary.source);
    wireShareCard(archetype, funStats, summary.player, summary.source);
    const key = weekKey(summary);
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

  const compareVs = typeof location !== "undefined"
    ? comparePromptFromSearch(location.search) : null;
  const compareSource = typeof location !== "undefined"
    ? compareSourceFromSearch(location.search) : "chesscom";
  function showComparePrompt() {
    const box = $("compare-prompt");
    if (!box || !compareVs) return;
    box.innerHTML = `<p>⚔️ <b>${esc(compareVs)}</b> shared their warrior
      personality and wants yours. Enter your
      ${esc(sourceLabel(compareSource))} username above, meet your
      coach, then share your card back.</p>`;
    const sourceSelect = $("source");
    if (sourceSelect) sourceSelect.value = compareSource;
    syncSourceLabel();
    box.classList.remove("hidden");
  }

  const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,24}$/;

  function deltaHtml(entry) {
    if (!entry?.previousSummary) return "";
    const delta = progressDelta(entry.previousSummary, entry.summary, {
      previousFocus: entry.previousCoach?.focusDetail || null,
      previousTarget: entry.previousPlan?.targetDetail || null,
      previousAxes: entry.previousArchetype?.axes || null,
      currentAxes: entry.archetype?.axes || null,
      previousStrengths: entry.previousCoach?.strengths || [],
      currentStrengths: entry.coach?.strengths || null,
    });
    if (!delta) return "";
    const when = entry.previousSavedAt
      ? new Date(entry.previousSavedAt).toLocaleDateString() : "last time";
    return `<article class="card since"><h2>🌱 Since last time (${esc(when)})</h2>` +
      delta.lines.map((line) => `<p>${esc(line)}</p>`).join("") +
      `<p class="note">${esc(delta.note)}</p></article>`;
  }

  function showWelcome(entry) {
    const banner = $("welcome");
    if (!entry) { banner.classList.add("hidden"); banner.innerHTML = ""; return; }
    const status = savedAnalysisStatus(entry);
    const date = new Date(entry.savedAt).toLocaleDateString(undefined,
      { year: "numeric", month: "short", day: "numeric" });
    let message = `Welcome back — showing your review from ${date}, ` +
      `based on ${fmt(entry.summary.games)} games. No need to redo it.`;
    if (status.retestDue) {
      message = `🎉 Re-test day is here — your review from ${date} ` +
        `(based on ${fmt(entry.summary.games)} games) is ready to compare. ` +
        `Refresh to see what moved.`;
    } else if (status.stale) {
      message += ` It's been ${status.ageDays} days, so a refresh would ` +
        `bring in your latest games.`;
    }
    banner.innerHTML = `<p>${esc(message)}</p>
      <div class="welcome-actions">
        <button type="button" id="welcome-refresh">Refresh with latest games</button>
        <button type="button" id="welcome-fresh" class="secondary">Start fresh</button>
      </div>
      <p class="note">Saved only in this browser — nothing was sent to
      a server. Clearing browser data erases it.</p>`;
    banner.classList.remove("hidden");
    $("welcome-refresh").addEventListener("click", () => {
      fillForm(entry.username, entry.months, entry.tz, entry.source);
      runAnalysis(entry.username, entry.months, entry.tz, entry.source);
    });
    $("welcome-fresh").addEventListener("click", () => {
      removeAnalysis(localStorage, entry.username, entry.months, entry.tz,
                     entry.source);
      banner.classList.add("hidden");
      $("dashboard").classList.add("hidden");
      $("empty").classList.remove("hidden");
      $("username").focus();
    });
  }

  function syncSourceLabel() {
    const source = normalizeSource($("source")?.value);
    const label = $("username-label");
    if (label) label.textContent = `${sourceLabel(source)} username`;
    const input = $("username");
    if (input) input.placeholder =
      source === "lichess" ? "e.g. DrNykterstein" : "e.g. hikaru";
  }
  function fillForm(username, months, tz, source = "chesscom") {
    const sourceSelect = $("source");
    if (sourceSelect) sourceSelect.value = normalizeSource(source);
    syncSourceLabel();
    $("username").value = username || "";
    $("months").value = months == null ? "" : String(months);
    const tzSelect = $("tz");
    if ([...tzSelect.options].some((o) => o.value === tz)) tzSelect.value = tz;
    else tzSelect.value = "__local";
  }

  async function runAnalysis(username, months, tz, source = "chesscom") {
    $("error").classList.add("hidden");
    if (!USERNAME_RE.test(username)) {
      $("error").textContent =
        `Enter a valid ${sourceLabel(source)} username (3–25 letters, digits, underscores or hyphens).`;
      $("error").classList.remove("hidden");
      return;
    }
    savePrefs(localStorage, { username, months, tz, source });
    const status = $("status");
    const bar = $("progress-bar");
    const label = $("progress-label");
    status.classList.remove("hidden");
    status.scrollIntoView({ behavior: "smooth", block: "center" });
    bar.style.width = "4%";
    label.textContent = `Fetching public ${sourceLabel(source)} games for ${username}…`;
    $("submit").disabled = true;
    try {
      const { games, skipped, capped, cap } =
        await fetchGamesForSource(source, username, months, {
        onProgress: ({ current, total, label: text }) => {
          label.textContent = text;
          bar.style.width = total ? `${Math.round((current / total) * 100)}%` : "4%";
        },
      });
      label.textContent = `Analyzing ${fmt(games.length)} games…`;
      bar.style.width = "100%";
      await new Promise((resolve) => setTimeout(resolve, 30));
      const summary = analyzeGames(games, { tzName: tz });
      summary.player = username;
      summary.months = months;
      summary.source = normalizeSource(source);
      summary.capped = Boolean(capped);
      summary.cap = cap || null;
      summary.skipped_count = skipped.length;
      const repairs = openingRepairs(games);
      const plan = accountabilityPlan(summary, repairs);
      const coach = coachSummary(summary);
      const principles = selectPrinciples(summary);
      label.textContent = "Meeting your pieces…";
      await new Promise((resolve) => setTimeout(resolve, 30));
      const funStats = computeFunStats(games);
      const archetype = archetypeForGames(games, summary, funStats);
      const engine = lichessEngineSummary(games);
      const saved = saveAnalysis(localStorage, {
        username, months, tz, source: summary.source,
        savedAt: new Date().toISOString(),
        games: summary.games, summary, repairs, principles, funStats,
        archetype, engine,
        coach: { focus: coach.focus?.title || null,
                 focusDetail: coach.focus || null,
                 strengths: coach.strengths.map((x) => x.title),
                 target: plan.target, retestDate: plan.retestDate },
        plan,
      });
      render(summary, games, { repairs, plan, principles, funStats,
        archetype, engine, deltaHtml: deltaHtml(saved.entry) });
      $("welcome").classList.add("hidden"); $("welcome").innerHTML = "";
      if (!saved.ok) {
        $("welcome").innerHTML =
          `<p>Your review is ready, but this browser could not save ` +
          `it for next time (storage is full or private mode). ` +
          `Everything else works as normal.</p>`;
        $("welcome").classList.remove("hidden");
      }
      $("dashboard").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (err) {
      $("error").innerHTML =
        `${esc(err.message || "Something went wrong.")} ` +
        `<button type="button" id="retry">Retry</button>`;
      $("error").classList.remove("hidden");
      $("retry").addEventListener("click", () => runAnalysis(username, months, tz, source));
    } finally {
      status.classList.add("hidden");
      $("submit").disabled = false;
    }
  }

  function analyze(event) {
    event.preventDefault();
    const username = $("username").value.trim();
    const monthsRaw = $("months").value;
    const months = monthsRaw === "" ? null : Number(monthsRaw);
    const tz = $("tz").value === "__local"
      ? Intl.DateTimeFormat().resolvedOptions().timeZone
      : $("tz").value;
    runAnalysis(username, months, tz, normalizeSource($("source")?.value));
  }

  function wireSavedDataControls() {
    $("export-state")?.addEventListener("click", () => {
      const blob = new Blob(
        [JSON.stringify(exportSavedState(localStorage), null, 2)],
        { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "blunder-atlas-saved-state.json";
      a.click();
      URL.revokeObjectURL(a.href);
    });
    $("import-state-file")?.addEventListener("change", async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        importSavedState(localStorage, JSON.parse(await file.text()));
        restoreSaved();
        $("saved-data-status").textContent =
          "Saved state imported — welcome back.";
      } catch (err) {
        $("saved-data-status").textContent = err.message || "Import failed.";
      }
      event.target.value = "";
    });
    $("forget-data")?.addEventListener("click", () => {
      forgetAllData(localStorage);
      $("welcome").classList.add("hidden");
      $("dashboard").classList.add("hidden");
      $("empty").classList.remove("hidden");
      $("saved-data-status").textContent =
        "Forgotten. This browser no longer holds any Blunder Atlas data.";
    });
  }

  function restoreSaved() {
    const prefs = loadPrefs(localStorage);
    if (prefs) fillForm(prefs.username, prefs.months, prefs.tz, prefs.source);
    const entry = latestAnalysis(localStorage);
    if (entry) {
      entry.summary.source = normalizeSource(entry.source);
      fillForm(entry.username, entry.months, entry.tz, entry.source);
      render(entry.summary, [], { repairs: entry.repairs || [],
        plan: entry.plan || null,
        principles: entry.principles || null,
        funStats: entry.funStats || null,
        archetype: entry.archetype || null,
        engine: entry.engine || null,
        deltaHtml: deltaHtml(entry), restored: true });
      showWelcome(entry);
    }
  }

  $("analyze-form").addEventListener("submit", analyze);
  $("source")?.addEventListener("change", syncSourceLabel);
  syncSourceLabel();
  globalThis.__blunderAtlasReady = true;
  wireSavedDataControls();
  showComparePrompt();
  restoreSaved();
}
