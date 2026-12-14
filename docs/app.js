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
export function openingRepairs(games, { minGames = 30, limit = 3 } = {}) {
  const groups = new Map();
  for (const g of games || []) {
    if (!g.opening) continue;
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
      return {
        name, games: b.n, wins: b.wins, draws: b.draws, losses: b.losses,
        pointsPer100: b.score_pct, likelyRange: [b.ci_low, b.ci_high],
        color, endings, sampleGames,
        advice: openingAdvice(name, color === "both colours" ? null : color),
        whatIsHappening:
          `${b.score_pct.toFixed(1)} points per 100 games, based on ${b.n} games` +
          ` (${b.wins}W/${b.draws}D/${b.losses}L), mostly as ${color}.` +
          (endings.length
            ? ` Losses most often end by ${endings.map((e) => `${e.how} (${e.n})`).join(" and ")}.`
            : ""),
      };
    })
    .filter((r) => r.pointsPer100 < 50)
    .sort((a, b) => a.pointsPer100 - b.pointsPer100 || b.games - a.games)
    .slice(0, limit);
}

export function weeklyActions(summary, repairs = []) {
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
      text: `One opening repair: ${repairs[0].name}. Review the last five losses and repair the first position you didn't understand.`,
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
    const goal = Math.min(50, Math.round((r.pointsPer100 + 5) * 10) / 10);
    target = `First target: ${r.name} from ${r.pointsPer100.toFixed(1)} toward ${goal.toFixed(1)} points per 100 games (based on ${r.games} games so far).`;
  } else {
    const overall = (summary.sections?.overall || [])[0];
    target = overall
      ? `First target: hold or lift your ${overall.score_pct.toFixed(1)} points per 100 games while the new habits bed in.`
      : "First target: bank a baseline, then we measure the next one against it.";
  }
  return { retestDate: dateText, target,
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
           tz: prefs.tz || "America/Los_Angeles" };
}
export function savePrefs(storage, prefs) {
  try {
    storageSet(storage, STORAGE_KEYS.prefs,
      JSON.stringify({ version: STORAGE_VERSION, ...prefs }));
    return true;
  } catch { return false; }
}

export function analysisKey(username, months, tz) {
  return [String(username || "").trim().toLowerCase(),
          months == null ? "all" : String(months), tz].join("|");
}
export function loadAnalyses(storage) {
  const data = readVersioned(storage, STORAGE_KEYS.analyses, null);
  if (!data || typeof data.entries !== "object" || !data.entries) return {};
  // Drop malformed entries rather than trusting them.
  return Object.fromEntries(Object.entries(data.entries).filter(([, e]) =>
    e && typeof e.savedAt === "string" && e.summary?.sections?.overall?.[0]));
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
  const key = analysisKey(entry.username, entry.months, entry.tz);
  const entries = loadAnalyses(storage);
  const existing = entries[key];
  const stored = { ...entry };
  if (existing && existing.savedAt !== entry.savedAt) {
    stored.previousSummary = existing.summary;
    stored.previousSavedAt = existing.savedAt;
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
export function removeAnalysis(storage, username, months, tz) {
  const entries = loadAnalyses(storage);
  delete entries[analysisKey(username, months, tz)];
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
  const rows = (summary?.sections?.by_opening || []).filter((r) => r.n >= 30);
  return rows.length
    ? rows.reduce((a, b) => (b.score_pct < a.score_pct ? b : a)) : null;
}
export function progressDelta(previous, current) {
  if (!previous?.sections?.overall?.[0] || !current?.sections?.overall?.[0]) {
    return null;
  }
  const lines = [];
  const p0 = previous.sections.overall[0], c0 = current.sections.overall[0];
  const dPoints = round1(c0.score_pct - p0.score_pct);
  lines.push(`Points scored ${p0.score_pct.toFixed(1)} → ${c0.score_pct.toFixed(1)} per 100 games (${dPoints >= 0 ? "+" : ""}${dPoints.toFixed(1)}), based on ${c0.n.toLocaleString("en-US")} games now vs ${p0.n.toLocaleString("en-US")} then.`);
  const pb = bestWindow(previous), cb = bestWindow(current);
  if (pb && cb) {
    lines.push(pb.label === cb.label
      ? `Your best window is still ${cb.label} (${cb.residual_pp >= 0 ? "+" : ""}${cb.residual_pp.toFixed(1)} vs expected, was ${pb.residual_pp >= 0 ? "+" : ""}${pb.residual_pp.toFixed(1)}).`
      : `Your best window moved from ${pb.label} to ${cb.label} (${cb.residual_pp >= 0 ? "+" : ""}${cb.residual_pp.toFixed(1)} vs expected).`);
  }
  const pl = leakingOpening(previous), cl = leakingOpening(current);
  if (pl && cl) {
    lines.push(pl.label === cl.label
      ? `${cl.label} is still the opening to repair: ${pl.score_pct.toFixed(1)} → ${cl.score_pct.toFixed(1)} points per 100 games.`
      : `The opening to repair changed from ${pl.label} (${pl.score_pct.toFixed(1)}) to ${cl.label} (${cl.score_pct.toFixed(1)} points per 100 games).`);
  }
  return { lines,
    note: "Periods overlap, so treat this as a gentle trend, not a before/after experiment." };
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


  function coachCard(summary) {
    const c = coachSummary(summary);
    const strengths = c.strengths.length
      ? `<div class="strength-grid">` + c.strengths.map((x) =>
          `<div class="strength-chip"><b>✓ ${esc(x.title)}</b><span>${esc(x.evidence)}</span></div>`).join("") + "</div>"
      : `<p>Play a few more games and your strengths will show up here with the numbers that earned them.</p>`;
    const focus = c.focus
      ? `<div class="focus-box"><h3>${esc(c.focus.title)}</h3><p>${esc(c.focus.evidence)}</p><p>${esc(c.focus.action)}</p></div>`
      : "";
    return `<article class="card coach"><p class="coach-eyebrow">💬 From your coach</p>
      <h2>${esc(c.headline)}</h2>
      <h3 class="strengths-h">What's already working</h3>${strengths}${focus}</article>`;
  }

  function weekCard(summary, repairs) {
    const actions = weeklyActions(summary, repairs);
    const key = `blunder-atlas-week:${String(summary.player || "").toLowerCase()}`;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch { saved = {}; }
    const items = actions.map((a) => `
      <li><label class="week-item">
        <input type="checkbox" data-week-action="${esc(a.id)}" ${saved[a.id] ? "checked" : ""}>
        <span><b>${esc(a.text)}</b><small>${esc(a.why)}</small></span>
      </label></li>`).join("");
    const done = actions.filter((a) => saved[a.id]).length;
    return `<article class="card week"><h2>📅 Your week</h2>
      <p class="note">Small, concrete, checkable. Tick them off — this
      browser remembers for ${esc(summary.player)}.</p>
      <p class="week-progress" id="week-progress">${done} of ${actions.length} done</p>
      <ul class="week-list">${items}</ul></article>`;
  }

  function openingRepairCards(repairs) {
    if (!repairs.length) {
      return `<article class="card"><h2>♟ Opening repairs</h2>
        <p>No opening with enough games is clearly leaking right now.
        Keep trusting your repertoire and spend the week on the
        pre-move check instead.</p></article>`;
    }
    const cards = repairs.map((r) => `<article class="card repair">
      <h3>${esc(r.name)}</h3>
      <p class="repair-score">${r.pointsPer100.toFixed(1)} points per 100 games</p>
      <p>${esc(r.whatIsHappening)}</p>
      <p><b>One repair idea:</b> ${esc(r.advice)}</p>
      ${r.sampleGames.length ? `<p class="sample-links">Start with these losses: ` +
        r.sampleGames.map((url, i) =>
          `<a href="${esc(url)}" target="_blank" rel="noopener">game ${i + 1}</a>`).join(" · ") + "</p>" : ""}
      </article>`).join("");
    return `<section class="repairs"><h2 class="section-title">♟ Opening repairs</h2>
      <p class="section-note">Not a new repertoire — one idea per line,
      from your own losses.</p><div class="repair-grid">${cards}</div></section>`;
  }

  const PIECE_GLYPHS = { K:"♔", Q:"♕", R:"♖", B:"♗", N:"♘", P:"♙",
                         k:"♚", q:"♛", r:"♜", b:"♝", n:"♞", p:"♟" };
  const savedDrills = loadDrillProgress(localStorage);
    drillState = savedDrills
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
    const d = STARTER_DRILLS[drillState.index];
    if (drillState.finished) {
      return `<article class="card drills"><h2>🎯 Starter drills</h2>
        <p class="drill-done">Pack complete — ${drillState.score} of
        ${STARTER_DRILLS.length}. No shame in the misses; they are
        exactly the reps that build the check.</p>
        <button type="button" id="drill-restart">Run it again</button></article>`;
    }
    return `<article class="card drills"><h2>🎯 Starter drills — stop the tactic before it lands</h2>
      <p class="note">Eight defensive positions: hanging pieces and
      forks. Before you answer, run the check: <b>what is en prise,
      and what forks exist after my move?</b></p>
      <p class="drill-meta">Drill ${drillState.index + 1} of ${STARTER_DRILLS.length}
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
    const d = STARTER_DRILLS[drillState.index];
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
        drillState.index === STARTER_DRILLS.length - 1 ? "Finish pack →" : "Next drill →";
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
      if (drillState.index === STARTER_DRILLS.length - 1) drillState.finished = true;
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

  function render(summary, games = [], options = {}) {
    const s = summary.sections;
    const o = s.overall[0];
    const repairs = options.repairs || openingRepairs(games);
    const period = summary.months ? `last ${summary.months} months` : "all history";
    const savedDrills = loadDrillProgress(localStorage);
    drillState = savedDrills
      ? { index: savedDrills.index, score: savedDrills.score,
          answered: Boolean(savedDrills.answered), finished: savedDrills.finished }
      : { index: 0, score: 0, answered: false, finished: false };
    $("dashboard").innerHTML = `
      <div class="dash-head">
        <h2>Welcome back, ${esc(summary.player)}</h2>
        <span class="meta">based on ${fmt(summary.games)} games · ${period} ·
          times in ${esc(summary.timezone)}</span>
      </div>
      ${options.deltaHtml || ""}
      ${coachCard(summary)}
      ${weekCard(summary, repairs)}
      ${openingRepairCards(repairs)}
      <div id="drills-slot">${drillCard()}</div>
      ${accountabilityCard(summary, repairs, options.plan || null)}
      <details class="numbers">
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
      </details>`;
    $("dashboard").classList.remove("hidden");
    $("empty").classList.add("hidden");
    wireDrills();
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

  const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{2,24}$/;

  function deltaHtml(entry) {
    if (!entry?.previousSummary) return "";
    const delta = progressDelta(entry.previousSummary, entry.summary);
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
      fillForm(entry.username, entry.months, entry.tz);
      runAnalysis(entry.username, entry.months, entry.tz);
    });
    $("welcome-fresh").addEventListener("click", () => {
      removeAnalysis(localStorage, entry.username, entry.months, entry.tz);
      banner.classList.add("hidden");
      $("dashboard").classList.add("hidden");
      $("empty").classList.remove("hidden");
      $("username").focus();
    });
  }

  function fillForm(username, months, tz) {
    $("username").value = username || "";
    $("months").value = months == null ? "" : String(months);
    const tzSelect = $("tz");
    if ([...tzSelect.options].some((o) => o.value === tz)) tzSelect.value = tz;
    else tzSelect.value = "__local";
  }

  async function runAnalysis(username, months, tz) {
    $("error").classList.add("hidden");
    if (!USERNAME_RE.test(username)) {
      $("error").textContent =
        "Enter a valid Chess.com username (3–25 letters, digits, underscores or hyphens).";
      $("error").classList.remove("hidden");
      return;
    }
    savePrefs(localStorage, { username, months, tz });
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
      await new Promise((resolve) => setTimeout(resolve, 30));
      const summary = analyzeGames(games, { tzName: tz });
      summary.player = username;
      summary.months = months;
      summary.skipped_count = skipped.length;
      const repairs = openingRepairs(games);
      const plan = accountabilityPlan(summary, repairs);
      const coach = coachSummary(summary);
      const saved = saveAnalysis(localStorage, {
        username, months, tz, savedAt: new Date().toISOString(),
        games: summary.games, summary, repairs,
        coach: { focus: coach.focus?.title || null,
                 target: plan.target, retestDate: plan.retestDate },
        plan,
      });
      render(summary, games, { repairs, plan,
        deltaHtml: deltaHtml(saved.entry) });
      showWelcome(saved.ok ? saved.entry : null);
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
      $("retry").addEventListener("click", () => runAnalysis(username, months, tz));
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
    runAnalysis(username, months, tz);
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
    if (prefs) fillForm(prefs.username, prefs.months, prefs.tz);
    const entry = latestAnalysis(localStorage);
    if (entry) {
      fillForm(entry.username, entry.months, entry.tz);
      render(entry.summary, [], { repairs: entry.repairs || [],
        plan: entry.plan || null, deltaHtml: deltaHtml(entry) });
      showWelcome(entry);
    }
  }

  $("analyze-form").addEventListener("submit", analyze);
  wireSavedDataControls();
  restoreSaved();
}
