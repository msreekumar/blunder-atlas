// Node tests for the static demo's analysis port (docs/app.js).
// Run: node --test tests/js/
// Synthetic fixtures only — no network, no real games. Parity against
// the Python implementation on real data is verified separately.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  analyzeGames,
  coachSummary,
  GLOSSARY,
  openingRepairs,
  weeklyActions,
  accountabilityPlan,
  STARTER_DRILLS,
  checkDrillAnswer,
  normalizeDrillGuess,
  boardSquares,
  bucket,
  daypart,
  fetchUserGames,
  normalizeGame,
  openingFromHeaders,
  round1,
  sessionPositions,
  wilsonCi,
  STORAGE_KEYS,
  MAX_SAVED_ANALYSES,
  loadPrefs,
  savePrefs,
  saveAnalysis,
  loadAnalyses,
  latestAnalysis,
  loadDrillProgress,
  saveDrillProgress,
  forgetAllData,
  exportSavedState,
  importSavedState,
  progressDelta,
  savedAnalysisStatus,
  selectPrinciples,
  computeFunStats,
  extractSanMoves,
} from "../../docs/app.js";
import { readFileSync } from "node:fs";

const game = (over = {}) => ({
  source: "chesscom",
  game_id: Math.random().toString(36).slice(2),
  end_time_ms: Date.UTC(2026, 0, 15, 20, 0, 0), // 12:00 Los Angeles
  color: "white",
  result: "W",
  opponent: "opp",
  player_rating: 1700,
  opponent_rating: 1700,
  time_class: "rapid",
  time_control: "600",
  opening: "London System",
  eco: "D02",
  termination: "resigned",
  move_count: 40,
  player_accuracy: null,
  opponent_accuracy: null,
  ...over,
});

test("round1 mimics Python round half-to-even", () => {
  assert.equal(round1(51.65), 51.6); // binary float is just under .65
  assert.equal(round1(2.25), 2.2); // exact half -> even
  assert.equal(round1(2.35), 2.4);
  assert.equal(round1(-1.25), -1.2);
  assert.equal(round1(0), 0);
});

test("wilson CI matches known values", () => {
  const [lo, hi] = wilsonCi(50, 100);
  assert.ok(Math.abs(lo - 0.4038) < 0.001);
  assert.ok(Math.abs(hi - 0.5962) < 0.001);
  assert.deepEqual(wilsonCi(0, 0), [0, 0]);
});

test("bucket computes score, CI, Elo residual", () => {
  const games = [
    game({ result: "W" }),
    game({ result: "D" }),
    game({ result: "L", player_rating: 1500, opponent_rating: 1900 }),
  ];
  const b = bucket("x", games);
  assert.equal(b.n, 3);
  assert.equal(b.wins, 1);
  assert.equal(b.score_pct, 50);
  assert.equal(b.small_sample, true);
  // Expected: (0.5 + 0.5 + ~0.091) / 3 = 36.4%; actual 50% -> +13.6pp
  assert.equal(b.expected_pct, 36.4);
  assert.equal(b.residual_pp, 13.6);
});

test("daypart boundaries", () => {
  assert.equal(daypart(5), "02:00-06:00");
  assert.equal(daypart(6), "06:00-15:00");
  assert.equal(daypart(15), "15:00-19:00");
  assert.equal(daypart(19), "19:00-23:00");
  assert.equal(daypart(23), "23:00-02:00");
  assert.equal(daypart(1), "23:00-02:00");
  assert.equal(daypart(2), "02:00-06:00");
});

test("sessions split after a >60 minute gap; tilt is same-session only", () => {
  const t0 = Date.UTC(2026, 0, 15, 8, 0, 0);
  const games = [
    game({ end_time_ms: t0, result: "L" }),
    game({ end_time_ms: t0 + 30 * 60_000, result: "W" }),
    game({ end_time_ms: t0 + 3 * 3600_000, result: "W" }), // new session
  ];
  assert.deepEqual(sessionPositions(games).map(([, p]) => p), [1, 2, 1]);
  const summary = analyzeGames(games);
  const after = summary.sections.after_previous;
  assert.equal(after.length, 1);
  assert.equal(after[0].label, "after a L");
  assert.equal(after[0].n, 1);
});

test("analyze buckets by local hour and color", () => {
  // 2026-01-15T04:00Z is 2026-01-14 20:00 in Los Angeles (UTC-8).
  const games = [
    game({ end_time_ms: Date.UTC(2026, 0, 15, 4, 0, 0), color: "white" }),
    game({ end_time_ms: Date.UTC(2026, 0, 15, 4, 30, 0), color: "black", result: "L" }),
  ];
  const summary = analyzeGames(games, { tzName: "America/Los_Angeles" });
  const hour20 = summary.sections.by_hour.find((b) => b.label === "20:00");
  assert.equal(hour20.n, 2);
  const wed = summary.sections.by_weekday.find((b) => b.label === "Wed");
  assert.equal(wed.n, 2);
  assert.equal(summary.sections.by_color[0].label, "white");
  assert.equal(summary.sections.by_color[0].score_pct, 100);
});

test("opening minimum sample and small-sample flag", () => {
  const games = Array.from({ length: 19 }, () => game());
  const summary = analyzeGames(games);
  assert.equal(summary.sections.by_opening.length, 0); // needs 20
  const games20 = [...games, game()];
  const summary20 = analyzeGames(games20);
  assert.equal(summary20.sections.by_opening.length, 1);
  assert.equal(summary20.sections.by_opening[0].small_sample, false);
});

const rawGame = (over = {}) => ({
  url: "https://www.chess.com/game/live/1",
  uuid: "abc",
  end_time: 1768435200,
  time_class: "blitz",
  time_control: "300",
  rules: "chess",
  white: { username: "Hero", rating: 1700, result: "win" },
  black: { username: "Villain", rating: 1650, result: "checkmated" },
  accuracies: { white: 82.5, black: 71.0 },
  pgn: '[ECO "B12"]\n[ECOUrl "https://www.chess.com/openings/Caro-Kann-Defense-Advance-Variation-3.e5"]\n\n1. e4 c6 2. d4 d5 3. e5 Bf5 1-0',
  ...over,
});

test("normalizeGame: win, opening slug, accuracies", () => {
  const { game: g, skip } = normalizeGame(rawGame(), "hero");
  assert.equal(skip, null);
  assert.equal(g.result, "W");
  assert.equal(g.termination, "checkmated");
  assert.equal(g.opening, "Caro Kann Defense Advance Variation");
  assert.equal(g.eco, "B12");
  assert.equal(g.move_count, 3);
  assert.equal(g.player_accuracy, 82.5);
  assert.equal(g.end_time_ms, 1768435200_000);
});

test("normalizeGame: draw, loss, variant, stranger", () => {
  const draw = rawGame({
    white: { username: "Hero", rating: 1700, result: "agreed" },
    black: { username: "Villain", rating: 1650, result: "agreed" },
  });
  assert.equal(normalizeGame(draw, "Hero").game.result, "D");
  const loss = rawGame({
    white: { username: "Hero", rating: 1700, result: "resigned" },
    black: { username: "Villain", rating: 1650, result: "win" },
  });
  const lg = normalizeGame(loss, "Hero").game;
  assert.equal(lg.result, "L");
  assert.equal(lg.termination, "resigned");
  assert.equal(normalizeGame(rawGame({ rules: "chess960" }), "Hero").game, null);
  assert.equal(normalizeGame(rawGame(), "SomeoneElse").game, null);
});

test("openingFromHeaders prefers Opening header", () => {
  assert.equal(
    openingFromHeaders({ Opening: "London System", ECOUrl: "https://x/openings/Foo" }),
    "London System"
  );
  assert.equal(openingFromHeaders({}), null);
});

test("fetchUserGames: serial months, progress, dedupe, sort", async () => {
  const calls = [];
  const payloads = {
    archives: {
      archives: [
        "https://api.chess.com/pub/player/hero/games/2026/01",
        "https://api.chess.com/pub/player/hero/games/2026/02",
      ],
    },
    "2026/01": { games: [rawGame()] },
    "2026/02": { games: [rawGame(), rawGame({ url: "https://www.chess.com/game/live/2", end_time: 1768435200 + 3600 })] },
  };
  const fetchImpl = async (url) => {
    calls.push(url);
    const key = url.endsWith("/archives") ? "archives" : url.slice(-7);
    return { ok: true, status: 200, json: async () => payloads[key] };
  };
  const progress = [];
  const { games } = await fetchUserGames("Hero", 12, {
    fetchImpl,
    onProgress: (p) => progress.push(p.label),
  });
  assert.equal(games.length, 2); // duplicate url deduped
  assert.equal(calls.length, 3);
  assert.ok(progress.some((l) => l.includes("month 1 of 2")));
  assert.ok(progress.some((l) => l.includes("month 2 of 2")));
});

test("fetchUserGames: unknown user and network failure are clean errors", async () => {
  const notFound = async () => ({ ok: false, status: 404, json: async () => ({}) });
  await assert.rejects(
    fetchUserGames("ghost", 12, { fetchImpl: notFound }),
    (err) => err.code === "unknown-user"
  );
  const boom = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(
    fetchUserGames("hero", 12, { fetchImpl: boom }),
    (err) => err.code === "network" && /CORS/.test(err.message)
  );
});

test("coachSummary: strengths first, plain language, no generic praise", () => {
  const summary = { sections: {
    overall: [{ label: "all games", n: 4090, score_pct: 51.6, residual_pp: 1.5 }],
    by_daypart_vs_expected: [
      { label: "02:00-06:00", n: 1239, score_pct: 48.7, residual_pp: -1.3 },
      { label: "15:00-19:00", n: 272, score_pct: 59.7, residual_pp: 9.3 }],
    by_opening: [{ label: "London System", n: 228, score_pct: 55.3 }],
    after_previous: [{ label: "after a L", n: 1792, score_pct: 51.4 }],
  } };
  const c = coachSummary(summary);
  assert.ok(c.strengths.length >= 3);
  assert.ok(c.strengths.some((s) => s.title.includes("15:00-19:00")));
  assert.ok(c.focus.title.includes("02:00-06:00"));
  const text = JSON.stringify(c);
  assert.ok(!text.includes("ACPL") && !text.includes("n="));
  assert.ok(c.accountability.includes("four weeks"));
  const empty = coachSummary({ sections: { overall: [
    { label: "all games", n: 5, score_pct: 80, residual_pp: 30 }] } });
  assert.equal(empty.strengths.length, 0);
  assert.ok(GLOSSARY.some(([term]) => term === "Points scored"));
});

test("openingRepairs: leaking lines with color, endings, advice, links", () => {
  const games = [];
  for (let i = 0; i < 40; i++) {
    games.push(game({
      opening: "Caro-Kann Defense Classical",
      color: "black",
      result: i < 14 ? "W" : i < 18 ? "D" : "L",
      termination: i >= 18 ? (i % 2 ? "checkmated" : "resigned") : "resigned",
      game_id: `https://www.chess.com/game/live/${1000 + i}`,
      end_time_ms: Date.UTC(2026, 0, 1 + i),
    }));
  }
  for (let i = 0; i < 40; i++) {
    games.push(game({ opening: "London System", result: "W" }));
  }
  for (let i = 0; i < 10; i++) {
    games.push(game({ opening: "Tiny Sample Gambit", result: "L" }));
  }
  const repairs = openingRepairs(games);
  assert.equal(repairs.length, 1);
  const r = repairs[0];
  assert.equal(r.name, "Caro-Kann Defense Classical");
  assert.equal(r.games, 40);
  assert.equal(r.pointsPer100, 40);
  assert.equal(r.color, "Black");
  assert.ok(r.whatIsHappening.includes("based on 40 games"));
  assert.ok(r.whatIsHappening.includes("checkmate"));
  assert.ok(r.advice.includes("Caro-Kann"));
  assert.ok(r.advice.includes("last five losses"));
  assert.equal(r.sampleGames.length, 3);
  assert.ok(r.sampleGames[0].endsWith("/1039")); // most recent loss first
  assert.equal(openingRepairs(games.filter((g) => g.opening === "London System")).length, 0);
});

test("weeklyActions + accountability: concrete, cited, dated", () => {
  const summary = { sections: {
    overall: [{ label: "all games", n: 1000, score_pct: 50, residual_pp: 0 }],
    by_daypart_vs_expected: [
      { label: "02:00-06:00", n: 400, score_pct: 46, residual_pp: -4 },
      { label: "15:00-19:00", n: 200, score_pct: 58, residual_pp: 8 }],
    after_previous: [{ label: "after a L", n: 400, score_pct: 42 }],
  } };
  const repairs = [{ name: "Slav Defense", games: 60, pointsPer100: 41.2,
    whatIsHappening: "41.2 points per 100 games, based on 60 games." }];
  const actions = weeklyActions(summary, repairs);
  assert.ok(actions.length >= 3 && actions.length <= 5);
  assert.ok(actions.some((a) => a.id === "session-window" && a.text.includes("Hard stop")));
  assert.ok(actions.some((a) => a.id === "opening-repair" && a.text.includes("Slav Defense")));
  assert.ok(actions.some((a) => a.id === "starter-drills"));
  assert.ok(actions.some((a) => a.id === "steadiness" && a.text.includes("Two-loss")));
  assert.ok(actions.every((a) => a.why.length > 10));
  const plan = accountabilityPlan(summary, repairs, new Date("2026-12-14T00:00:00Z"));
  assert.equal(plan.retestDate, "2027-01-11");
  assert.ok(plan.target.includes("41.2") && plan.target.includes("46.2"));
  assert.ok(plan.text.includes("re-run"));
});

test("starter drills: answer checking SAN/UCI, board parsing", () => {
  assert.equal(STARTER_DRILLS.length, 8);
  for (const d of STARTER_DRILLS) {
    assert.ok(d.accepted.length >= 1, d.id);
    const [san, uci] = d.accepted[0];
    assert.ok(checkDrillAnswer(d, san), `${d.id} SAN`);
    assert.ok(checkDrillAnswer(d, uci), `${d.id} UCI`);
    assert.ok(checkDrillAnswer(d, ` ${san.replace(/[+#]$/, "")} `), `${d.id} bare SAN`);
    assert.equal(checkDrillAnswer(d, "Ke2"), false, `${d.id} wrong move`);
    assert.equal(checkDrillAnswer(d, ""), false);
    const { rows, turn } = boardSquares(d.fen);
    assert.equal(rows.length, 8);
    assert.ok(rows.every((row) => row.length === 8));
    assert.ok(turn === "w" || turn === "b");
  }
  assert.equal(normalizeDrillGuess("0-0+"), "o-o");
});


/* Returning-visitor storage (v0.7.1) */
function fakeStorage({ quotaBytes = Infinity } = {}) {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      const next = new Map(map); next.set(k, String(v));
      const size = [...next.values()].reduce((a, s) => a + s.length, 0);
      if (size > quotaBytes) throw new Error("QuotaExceededError");
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    keys: () => [...map.keys()],
    _map: map,
  };
}
const summaryFixture = (score = 51.6, n = 1000) => ({
  player: "tester", months: 12, timezone: "America/Los_Angeles", games: n,
  sections: {
    overall: [{ label: "all games", n, wins: 500, draws: 32, losses: n - 532,
      score_pct: score, ci_low: score - 3, ci_high: score + 3,
      small_sample: false, expected_pct: 50, residual_pp: score - 50 }],
    by_daypart_vs_expected: [
      { label: "15:00-19:00", n: 200, score_pct: 58, residual_pp: 8 },
      { label: "02:00-06:00", n: 400, score_pct: 46, residual_pp: -4 }],
    by_opening: [
      { label: "Slav Defense", n: 60, score_pct: 41.2 },
      { label: "London System", n: 200, score_pct: 55.3 }],
  },
});
const entryFixture = (user, savedAt, score) => ({
  username: user, months: 12, tz: "America/Los_Angeles", savedAt,
  games: 1000, summary: summaryFixture(score), repairs: [],
  coach: { focus: "One focus", target: "target", retestDate: "2027-01-11" },
  plan: { retestDate: "2027-01-11", target: "target", text: "deal" },
});

test("storage: prefs + analysis save/restore, previous kept for delta", () => {
  const s = fakeStorage();
  assert.equal(loadPrefs(s), null);
  savePrefs(s, { username: "tester", months: 12, tz: "UTC" });
  assert.deepEqual(loadPrefs(s), { username: "tester", months: 12, tz: "UTC" });
  const first = saveAnalysis(s, entryFixture("tester", "2026-12-01T00:00:00Z", 50));
  assert.equal(first.ok, true);
  const second = saveAnalysis(s, entryFixture("tester", "2026-12-14T00:00:00Z", 51.6));
  assert.equal(second.ok, true);
  assert.equal(second.entry.previousSavedAt, "2026-12-01T00:00:00Z");
  assert.equal(latestAnalysis(s).summary.sections.overall[0].score_pct, 51.6);
  const delta = progressDelta(second.entry.previousSummary, second.entry.summary);
  assert.ok(delta.lines[0].includes("50.0 → 51.6"));
  assert.ok(delta.lines.some((l) => l.includes("best window is still 15:00-19:00")));
  assert.ok(delta.lines.some((l) => l.includes("Slav Defense is still")));
  assert.ok(delta.note.includes("overlap"));
});

test("storage: prune to cap, quota prunes oldest, corruption cleared", () => {
  const s = fakeStorage();
  for (let i = 0; i < MAX_SAVED_ANALYSES + 3; i++) {
    saveAnalysis(s, entryFixture(`user${i}`,
      `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00Z`, 50));
  }
  assert.equal(Object.keys(loadAnalyses(s)).length, MAX_SAVED_ANALYSES);
  assert.equal(latestAnalysis(s).username, `user${MAX_SAVED_ANALYSES + 2}`);

  const tiny = fakeStorage({ quotaBytes: 4000 });
  const r1 = saveAnalysis(tiny, entryFixture("a", "2026-12-01T00:00:00Z", 50));
  const r2 = saveAnalysis(tiny, entryFixture("b", "2026-12-02T00:00:00Z", 51));
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true); // oldest pruned to fit quota
  assert.equal(latestAnalysis(tiny).username, "b");

  s.setItem(STORAGE_KEYS.analyses, "{not json");
  assert.deepEqual(loadAnalyses(s), {});
  assert.equal(s.getItem(STORAGE_KEYS.analyses), null); // cleared safely
  s.setItem(STORAGE_KEYS.prefs, JSON.stringify({ version: 999, username: "x" }));
  assert.equal(loadPrefs(s), null); // version mismatch ignored + cleared
  assert.equal(s.getItem(STORAGE_KEYS.prefs), null);
});

test("storage: drills, export/import round-trip, forget everything", () => {
  const s = fakeStorage();
  savePrefs(s, { username: "tester", months: 6, tz: "UTC" });
  saveAnalysis(s, entryFixture("tester", "2026-12-14T00:00:00Z", 51.6));
  saveDrillProgress(s, { index: 3, score: 2, answered: true,
    finished: false, bestScore: 5, completedCount: 1 });
  assert.equal(loadDrillProgress(s).index, 3);
  assert.equal(loadDrillProgress(s).answered, true);
  s.setItem("blunder-atlas-week:tester", JSON.stringify({ "session-window": true }));
  s.setItem("unrelated", "keep me");
  const exported = exportSavedState(s);
  assert.equal(exported.kind, "blunder-atlas-browser-state");
  const s2 = fakeStorage();
  const result = importSavedState(s2, exported);
  assert.equal(result.analyses, 1);
  assert.equal(loadPrefs(s2).username, "tester");
  assert.equal(loadDrillProgress(s2).bestScore, 5);
  assert.ok(s2.getItem("blunder-atlas-week:tester").includes("session-window"));
  assert.throws(() => importSavedState(s2, { kind: "nope" }), /not a Blunder Atlas/);
  const removed = forgetAllData(s);
  assert.ok(removed >= 4);
  assert.equal(loadPrefs(s), null);
  assert.equal(latestAnalysis(s), null);
  assert.equal(s.getItem("unrelated"), "keep me"); // only our keys
});

test("storage: staleness and re-test due", () => {
  const entry = entryFixture("tester", "2026-12-01T00:00:00Z", 50);
  assert.equal(savedAnalysisStatus(entry, new Date("2026-12-05T00:00:00Z")).stale, false);
  assert.equal(savedAnalysisStatus(entry, new Date("2026-12-20T00:00:00Z")).stale, true);
  assert.equal(savedAnalysisStatus(entry, new Date("2027-01-11T00:00:00Z")).retestDue, true);
});

test("mobile CSS: viewport, tap targets, no fixed overflow widths", () => {
  const html = readFileSync(new URL("../../docs/index.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../docs/app.css", import.meta.url), "utf8");
  assert.ok(html.includes('name="viewport" content="width=device-width, initial-scale=1"'));
  assert.ok(css.includes("@media (max-width:640px)"));
  assert.ok(css.includes("overflow-x:clip"));
  assert.ok(css.includes("env(safe-area-inset-left)"));
  assert.ok(/input,select,button\{font-size:16px\}/.test(css));
  assert.ok(css.includes("min-height:48px"));
  assert.ok(css.includes(".table-scroll{overflow-x:auto"));
  assert.ok(css.includes("width:min(100%,92vw)"));
  assert.ok(css.includes("minmax(min(320px,100%),1fr)"));
  assert.ok(!/(^|[^-])width:\s*(7\d\d|[89]\d\d|\d{4,})px/.test(css),
    "no fixed widths wider than a phone viewport");
});


test("selectPrinciples: Layer-0 signals choose king safety first", () => {
  const summary = { sections: {
    overall: [{ n: 4090, wins: 2032, draws: 159, losses: 1899,
                score_pct: 51.6, residual_pp: 1.5 }],
    by_termination: [{ label: "checkmated", n: 1202, wins: 0,
                       draws: 0, losses: 1202, score_pct: 0 }],
    by_daypart_vs_expected: [
      { label: "15:00-19:00", n: 272, score_pct: 59.7, residual_pp: 9.3 },
      { label: "02:00-06:00", n: 1239, score_pct: 48.7, residual_pp: -1.3 }],
    by_opening: [{ label: "Slav Defense", n: 57, score_pct: 41.2 }],
    by_color: [
      { label: "white", n: 2045, score_pct: 53.1 },
      { label: "black", n: 2045, score_pct: 50.1 }],
    after_previous: [{ label: "after a L", n: 1792, score_pct: 51.4 }],
  } };
  const chosen = selectPrinciples(summary);
  assert.equal(chosen.primary.id, "king_safety_first");
  assert.match(chosen.primary.why, /63% of your losses/);
  assert.match(chosen.primary.why, /4,090 games/);
  assert.equal(chosen.supporting[0].id, "opponent_threat_check");
  assert.match(chosen.attribution, /Smirnov/);
  assert.match(chosen.basis, /Layer-0/);
  const empty = selectPrinciples({ sections: { overall: [
    { n: 5, wins: 2, draws: 1, losses: 2, score_pct: 50 }] } });
  assert.equal(empty.primary, null);
  assert.match(empty.note, /Not enough/);
});

const funGame = (pgn, over = {}) => game({ pgn, ...over });
const SCHOLARS = '[White "Hero"]\n[Black "Villain"]\n\n1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0';
const EN_PASSANT_CASTLE = '[White "Hero"]\n\n1. e4 a6 2. e5 d5 3. exd6 cxd6 4. Nf3 Nf6 5. Bc4 e6 6. O-O Be7 *';
const PROMOTION_RACE = '[White "Hero"]\n\n1. h4 a5 2. h5 a4 3. h6 a3 4. hxg7 axb2 5. gxh8=Q bxa1=Q *';
const FOOLS_MATE_BLACK = '[Black "Hero"]\n\n1. f3 e5 2. g4 Qh4# 0-1';
const PROTECTED_BISHOP = '[White "Hero"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2 d5 9. exd5 Nxd5 *';

test("computeFunStats: parity fixtures (mate, e.p., castle, promotion)", () => {
  const scholars = computeFunStats([funGame(SCHOLARS)]);
  assert.equal(scholars.games_parsed, 1);
  assert.deepEqual(scholars.moved, { pawn: 1, bishop: 1, queen: 2 });
  assert.deepEqual(scholars.mates_by, { queen: 1 });
  assert.deepEqual(scholars.protected, {}); // Qh5 attacked, undefended
  assert.equal(scholars.queen.avg_first_move, 3);
  assert.equal(scholars.first_capture.avg_move, 4);

  const ep = computeFunStats([funGame(EN_PASSANT_CASTLE, { result: "D" })]);
  assert.deepEqual(ep.captures_by, { pawn: 1 });
  assert.deepEqual(ep.given_away, { pawn: 1 });
  assert.equal(ep.moved.king, 1);
  assert.equal(ep.king.max_distance_from_home, 2);

  const promo = computeFunStats([funGame(PROMOTION_RACE, { result: "D" })]);
  assert.equal(promo.promotions, 1);
  assert.deepEqual(promo.promotions_to, { queen: 1 });
  assert.deepEqual(promo.given_away, { pawn: 1, rook: 1 });
  assert.equal(promo.queen.survival_pct, 100);

  const black = computeFunStats([funGame(FOOLS_MATE_BLACK, { color: "black" })]);
  assert.deepEqual(black.mates_by, { queen: 1 });
  assert.equal(black.queen.avg_first_move, 2);

  const prot = computeFunStats([funGame(PROTECTED_BISHOP, { result: "D" })]);
  assert.deepEqual(prot.protected, { bishop: 1 });
  assert.deepEqual(prot.most_protected, { piece: "bishop", count: 1 });

  const illegal = computeFunStats([
    funGame('[White "Hero"]\n\n1. e4 e5 2. Ke3 *'),
    funGame(SCHOLARS),
  ]);
  assert.equal(illegal.games_parsed, 1);
  assert.equal(illegal.games_skipped, 1);
  assert.match(illegal.share_text, /piece personality/);
  assert.deepEqual(extractSanMoves(SCHOLARS),
    ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"]);
});

test("demo module loads in a browser-like DOM (submit wiring survives)", async () => {
  const el = () => ({ addEventListener() {}, classList: { add() {}, remove() {} },
    style: {}, value: "", innerHTML: "", textContent: "",
    scrollIntoView() {}, querySelectorAll: () => [], querySelector: () => null });
  globalThis.document = { getElementById: () => el(),
    querySelectorAll: () => [], querySelector: () => null,
    createElement: () => el() };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  try {
    await import("../../docs/app.js?dom-smoke=1");
  } finally {
    delete globalThis.document;
    delete globalThis.localStorage;
  }
});
