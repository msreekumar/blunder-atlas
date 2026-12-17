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
  pieceCoachingTip,
  extractSanMoves,
  computeArchetype,
  computeAxes,
  archetypeSignals,
  archetypeForGames,
  personalityShareText,
  compareLink,
  canCopyPngToClipboard,
  copyPngBlobToClipboard,
  copyCardImageLabel,
  canShareCardFile,
  comparePromptFromSearch,
  drawShareCard,
  wrapCanvasText,
  SHARE_CARD_WIDTH,
  SHARE_CARD_HEIGHT,
  normalizeLichessGame,
  parseLichessNdjson,
  fetchLichessGames,
  fetchGamesForSource,
  lichessEngineSummary,
  lichessWinPct,
  specificOpeningRepair,
  formatMoveSequence,
  analysisKey,
  compareSourceFromSearch,
  DASHBOARD_SECTIONS,
  pickActiveSectionId,
  sectionNavHtml,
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
  assert.deepEqual(loadPrefs(s),
    { username: "tester", months: 12, tz: "UTC", source: "chesscom" });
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

/* Warrior archetype (v0.9): same signal fixtures as
   tests/test_archetype.py — same archetypes, same axis scores. */
const archSignals = (over = {}) => ({
  games: 1000, wins: 500, draws: 50, losses: 450,
  score_pct: 52.5, residual_pp: 0, accuracy: 75, accuracy_games: 500,
  mate_wins: 100, mate_win_share: 20, mate_losses: 200,
  mate_loss_share: 44.4, resign_losses: 100, resign_loss_share: 22.2,
  draw_rate: 5, after_loss_score: 52.5, after_loss_games: 400,
  after_loss_delta: 0, night_games: 100, timed_games: 1000,
  night_share: 10, best_daypart: "15:00-19:00",
  best_daypart_residual: 2, best_daypart_games: 200,
  avg_moves: 39, move_games: 1000, short_wins: 100,
  short_win_share: 20, long_games: 400, long_game_share: 40,
  distinct_openings: 100, named_opening_games: 1000,
  top_opening_share: 10, effective_openings: 20,
  gambit_games: 50, gambit_share: 5, fun_games: 1000,
  queen_out_by_10_pct: 30, queen_avg_first_move: 12,
  queen_survival_pct: 50, first_capture_avg_move: 6.5,
  first_capture_player_pct: 50, first_capture_games: 990,
  promotions: 50, promotions_per_100: 5, king_avg_moves_in_wins: 3,
  conversion_pct: null, conversion_games: 0, save_pct: null,
  save_games: 0, engine_enriched: false, ...over,
});
const ATTACKER = archSignals({
  mate_wins: 200, mate_win_share: 40, queen_out_by_10_pct: 65,
  queen_avg_first_move: 7, queen_survival_pct: 35, short_wins: 225,
  short_win_share: 45, first_capture_player_pct: 62,
  first_capture_avg_move: 4.5, avg_moves: 28, long_games: 150,
  long_game_share: 15, draws: 20, draw_rate: 2, accuracy: 70 });
const FORTRESS = archSignals({
  mate_wins: 50, mate_win_share: 10, queen_out_by_10_pct: 15,
  queen_avg_first_move: 16, queen_survival_pct: 75, short_wins: 50,
  short_win_share: 10, first_capture_player_pct: 42,
  first_capture_avg_move: 8, avg_moves: 52, long_games: 650,
  long_game_share: 65, draws: 180, draw_rate: 18, accuracy: 78,
  resign_losses: 45, resign_loss_share: 10, mate_losses: 135,
  mate_loss_share: 30, after_loss_delta: 2, after_loss_score: 54.5 });
const SURGEON = archSignals({
  accuracy: 90, residual_pp: 4, conversion_pct: 80,
  conversion_games: 200, save_pct: 35, save_games: 200,
  engine_enriched: true, avg_moves: 42 });
const NIGHT_OWL = archSignals({
  night_games: 850, night_share: 85, resign_losses: 68,
  resign_loss_share: 15.1, mate_losses: 285, mate_loss_share: 63.3,
  after_loss_delta: -0.2, after_loss_score: 52.3 });

test("archetype: attacker/fortress/surgeon/night-owl parity fixtures", () => {
  const cases = [
    [ATTACKER, "relentless_attacker", null,
     { aggression: 90, resilience: 59, precision: 45, patience: 11, chaos: 60 }],
    [FORTRESS, "fortress", "comeback_artist",
     { aggression: 16, resilience: 67, precision: 57, patience: 90, chaos: 35 }],
    [SURGEON, "surgeon", null,
     { aggression: 41, resilience: 60, precision: 92, patience: 47, chaos: 46 }],
    [NIGHT_OWL, "night_owl_warrior", "comeback_artist",
     { aggression: 41, resilience: 74, precision: 52, patience: 44, chaos: 46 }],
  ];
  for (const [fixture, primary, secondary, scores] of cases) {
    const a = computeArchetype(fixture);
    assert.equal(a.primary.id, primary);
    assert.equal(a.secondary?.id ?? null, secondary);
    assert.deepEqual(Object.fromEntries(Object.entries(a.axes)
      .map(([k, v]) => [k, v.score])), scores);
    for (const axis of Object.values(a.axes)) {
      assert.ok(axis.score >= 0 && axis.score <= 100);
      assert.ok(axis.evidence.length, "every axis cites numbers");
    }
  }
});

test("archetype: small sample forming, missing signals drop out", () => {
  const small = computeArchetype(archSignals(
    { games: 20, wins: 10, draws: 1, losses: 9 }));
  assert.equal(small.primary.id, "warrior_in_formation");
  assert.equal(small.confidence, "forming");
  assert.equal(computeArchetype(archSignals({ games: 50 })).confidence,
               "provisional");
  const sparse = computeAxes(archSignals({
    fun_games: 0, queen_out_by_10_pct: null,
    queen_avg_first_move: null, queen_survival_pct: null,
    first_capture_avg_move: null, first_capture_player_pct: null,
    first_capture_games: 0, promotions_per_100: null, avg_moves: null,
    move_games: 0, short_win_share: null, long_game_share: null,
    distinct_openings: null, named_opening_games: 0,
    effective_openings: null, gambit_share: null, accuracy: null,
    accuracy_games: 0 }));
  assert.equal(sparse.chaos.score, null);
  assert.deepEqual(sparse.aggression.components.map((c) => c.id),
                   ["mate_wins"]);
});

test("archetype: signals from games + share text + compare prompt", () => {
  const games = Array.from({ length: 100 }, (_, i) => game({
    game_id: `g${i}`,
    result: i < 50 ? "W" : i < 55 ? "D" : "L",
    opening: i % 10 === 0 ? "Kings Gambit" : `Opening ${i % 7}`,
    termination: i % 4 === 0 ? "checkmated" : "resigned",
    move_count: i % 5 === 0 ? 20 : 45, player_accuracy: 80,
    end_time_ms: Date.UTC(2026, 0, 1, 20) + i * 3600_000,
  }));
  const summary = analyzeGames(games);
  const signals = archetypeSignals(games, summary, null);
  assert.equal(signals.games, 100);
  assert.equal(signals.short_wins, 10);
  assert.equal(signals.long_game_share, 80);
  assert.equal(signals.gambit_games, 10);
  assert.equal(signals.distinct_openings, 8);
  const a = archetypeForGames(games, summary, null);
  assert.equal(a.confidence, "established");
  const fun = { cards: [
    { headline: "Your rook is your favorite piece" },
    { headline: "Your queen comes to the rescue" }] };
  const text = personalityShareText(computeArchetype(NIGHT_OWL), fun, "Hero");
  assert.match(text, /The Night-Owl Warrior \(with a streak of The Comeback Artist\)/);
  assert.match(text, /♜ Your rook is your favorite piece/);
  assert.match(text, /Compare yours/);
  assert.match(text, /\?vs=Hero/);
  assert.equal(comparePromptFromSearch("?vs=Hero"), "Hero");
  assert.equal(comparePromptFromSearch("?vs=<script>"), null);
  assert.equal(comparePromptFromSearch(""), null);
});

test("share card: canvas draws at portrait size, text wraps", () => {
  const calls = [];
  const ctx = {
    fillStyle: "", strokeStyle: "", lineWidth: 1, font: "",
    textAlign: "left",
    fillRect: (...a) => calls.push(["fillRect", ...a]),
    strokeRect: (...a) => calls.push(["strokeRect", ...a]),
    fillText: (text, x, y) => calls.push(["fillText", text, x, y]),
    measureText: (text) => ({ width: text.length * 18 }),
    beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
    rect() {}, roundRect() {}, fill() {},
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  const fun = { cards: [
    { headline: "Your rook is your favorite piece" },
    { headline: "Your knight is the piece you give away most" },
    { headline: "Your queen comes to the rescue" }] };
  drawShareCard(canvas, computeArchetype(NIGHT_OWL), fun, "Hero");
  assert.equal(canvas.width, SHARE_CARD_WIDTH);
  assert.equal(canvas.height, SHARE_CARD_HEIGHT);
  assert.equal(SHARE_CARD_WIDTH, 1080);
  assert.equal(SHARE_CARD_HEIGHT, 1350);
  const texts = calls.filter(([k]) => k === "fillText").map(([, t]) => t);
  assert.ok(texts.some((t) => t.includes("Night-Owl")));
  assert.ok(texts.some((t) => t.includes("?vs=Hero")));
  assert.ok(texts.some((t) => t === "Aggression"));
  assert.deepEqual(wrapCanvasText(ctx, "one two three four", 130),
                   ["one two", "three", "four"]);
});

test("share UX: compare link, PNG clipboard copy, honest labels", async () => {
  assert.equal(compareLink("Hero"),
    "https://msreekumar.github.io/blunder-atlas/?vs=Hero");
  assert.equal(compareLink("Hero", "lichess"),
    "https://msreekumar.github.io/blunder-atlas/?vs=Hero&src=lichess");
  assert.equal(compareLink(null),
    "https://msreekumar.github.io/blunder-atlas/");
  // Compare link is only the URL — none of the share text rides along.
  assert.doesNotMatch(compareLink("Hero"), /Night-Owl|Compare yours/);

  class FakeClipboardItem {
    constructor(data) { this.data = data; }
    static supports(type) { return type === "image/png"; }
  }
  const written = [];
  const nav = { clipboard: { write: async (items) => written.push(items) } };
  assert.equal(canCopyPngToClipboard(nav, FakeClipboardItem), true);
  assert.equal(canCopyPngToClipboard({}, FakeClipboardItem), false);
  assert.equal(canCopyPngToClipboard(nav, null), false);
  class NoPngItem { static supports() { return false; } }
  assert.equal(canCopyPngToClipboard(nav, NoPngItem), false);

  const blob = new Blob(["png"], { type: "image/png" });
  assert.equal(await copyPngBlobToClipboard(blob, nav, FakeClipboardItem),
               true);
  assert.equal(written.length, 1);
  assert.equal(written[0][0].data["image/png"], blob);
  // Promise-valued item (Safari user-activation path) also works.
  assert.equal(await copyPngBlobToClipboard(
    Promise.resolve(blob), nav, FakeClipboardItem), true);
  // Unsupported / rejecting clipboard -> false, caller downloads.
  assert.equal(await copyPngBlobToClipboard(blob, {}, FakeClipboardItem),
               false);
  const denying = { clipboard: { write: async () => { throw new Error("no"); } } };
  assert.equal(await copyPngBlobToClipboard(blob, denying, FakeClipboardItem),
               false);

  assert.equal(copyCardImageLabel(true), "Copy card image");
  assert.match(copyCardImageLabel(false), /downloads instead/);

  const file = { name: "card.png" };
  assert.equal(canShareCardFile(
    { share() {}, canShare: ({ files }) => files[0] === file }, file), true);
  assert.equal(canShareCardFile({ share() {}, canShare: () => false }, file),
               false);
  assert.equal(canShareCardFile({}, file), false);
  assert.equal(canShareCardFile(
    { share() {}, canShare() { throw new Error("no"); } }, file), false);
});

test("archetype persists in returning-visitor storage", () => {
  const storage = fakeStorage();
  const archetype = computeArchetype(NIGHT_OWL);
  const summary = analyzeGames([game(), game({ result: "L" })]);
  summary.player = "Hero";
  const saved = saveAnalysis(storage, {
    username: "Hero", months: 12, tz: "America/Los_Angeles",
    savedAt: new Date().toISOString(), games: summary.games,
    summary, repairs: [], principles: null, funStats: null,
    archetype, coach: {}, plan: null,
  });
  assert.equal(saved.ok, true);
  const restored = latestAnalysis(storage);
  assert.equal(restored.archetype.primary.id, "night_owl_warrior");
  assert.equal(restored.archetype.axes.resilience.score, 74);
});


/* ---- v0.10: Lichess demo support ---------------------------------- */
const lichessRaw = (over = {}) => ({
  id: "abcd1234", rated: true, variant: "standard", speed: "rapid",
  perf: "rapid", createdAt: 1765000000000, lastMoveAt: 1765000600000,
  status: "mate", winner: "white",
  players: {
    white: { user: { name: "Hero", id: "hero" }, rating: 1800,
             analysis: { inaccuracy: 2, mistake: 1, blunder: 0,
                         acpl: 31, accuracy: 88 } },
    black: { user: { name: "Rival", id: "rival" }, rating: 1750,
             analysis: { inaccuracy: 4, mistake: 2, blunder: 1,
                         acpl: 55, accuracy: 79 } },
  },
  opening: { eco: "D02", name: "London System", ply: 5 },
  clock: { initial: 600, increment: 5 },
  moves: "d4 d5 Bf4 Nf6 e3 e6 Nf3 c5 c3 Nc6",
  pgn: '[White "Hero"]\n[Black "Rival"]\n\n1. d4 d5 2. Bf4 Nf6 3. e3 e6 1-0',
  analysis: [{ eval: 20 }, { eval: 10 }, { eval: 30 }],
  ...over,
});

test("lichess normalize: shape, termination mapping, accuracy, evals", () => {
  const { game: g, skip } = normalizeLichessGame(lichessRaw(), "hero");
  assert.equal(skip, null);
  assert.equal(g.source, "lichess");
  assert.equal(g.game_id, "https://lichess.org/abcd1234");
  assert.equal(g.color, "white");
  assert.equal(g.result, "W");
  assert.equal(g.termination, "checkmated"); // mate -> chesscom vocab
  assert.equal(g.time_class, "rapid");
  assert.equal(g.time_control, "600+5");
  assert.equal(g.opening, "London System");
  assert.equal(g.player_accuracy, 88);
  assert.equal(g.lichess_evals.length, 3);
  assert.equal(g.lichess_counts.acpl, 31);

  const resignLoss = normalizeLichessGame(lichessRaw({
    status: "resign", winner: "white",
    players: {
      white: { user: { name: "Rival" }, rating: 1900 },
      black: { user: { name: "Hero" }, rating: 1800 },
    },
  }), "Hero").game;
  assert.equal(resignLoss.color, "black");
  assert.equal(resignLoss.result, "L");
  assert.equal(resignLoss.termination, "resigned");

  const timeout = normalizeLichessGame(
    lichessRaw({ status: "timeout", winner: "black" }), "Hero").game;
  assert.equal(timeout.termination, "timeout");
  assert.equal(timeout.result, "L");

  const draw = normalizeLichessGame(
    lichessRaw({ status: "stalemate", winner: undefined }), "Hero").game;
  assert.equal(draw.result, "D");
  assert.equal(draw.termination, "stalemate");

  const variant = normalizeLichessGame(
    lichessRaw({ variant: "chess960" }), "Hero");
  assert.equal(variant.game, null);
  assert.match(variant.skip, /variant/);
  const absent = normalizeLichessGame(lichessRaw(), "SomeoneElse");
  assert.equal(absent.game, null);
});

test("lichess NDJSON parse + fetch: params, errors, cap note", async () => {
  const ndjson = [JSON.stringify(lichessRaw()),
                  JSON.stringify(lichessRaw({ id: "efgh5678",
                    lastMoveAt: 1765001200000 })),
                  "not json", ""].join("\n");
  const parsed = parseLichessNdjson(ndjson, "Hero");
  assert.equal(parsed.games.length, 2);
  assert.equal(parsed.skipped.length, 1);

  let seenUrl = null;
  const okFetch = async (url, opts) => {
    seenUrl = url;
    assert.equal(opts.headers.Accept, "application/x-ndjson");
    return { ok: true, status: 200, text: async () => ndjson };
  };
  const { games, capped } = await fetchLichessGames("Hero", 12, {
    fetchImpl: okFetch, now: new Date("2026-12-15T00:00:00Z") });
  assert.equal(games.length, 2);
  assert.equal(capped, false);
  assert.match(seenUrl, /lichess\.org\/api\/games\/user\/hero\?/);
  assert.match(seenUrl, /perfType=bullet%2Cblitz%2Crapid%2Cclassical/);
  assert.match(seenUrl, /evals=true/);
  assert.match(seenUrl, /pgnInJson=true/);
  assert.match(seenUrl, /max=5000/);
  assert.match(seenUrl, /since=\d+/);

  const viaDispatch = await fetchGamesForSource("lichess", "Hero", 12,
    { fetchImpl: okFetch, now: new Date("2026-12-15T00:00:00Z") });
  assert.equal(viaDispatch.games[0].source, "lichess");

  await assert.rejects(
    fetchLichessGames("Ghost", 12, { fetchImpl: async () =>
      ({ ok: false, status: 404, text: async () => "" }) }),
    /No Lichess player/);
  await assert.rejects(
    fetchLichessGames("Hero", 12, { fetchImpl: async () =>
      ({ ok: false, status: 429, text: async () => "" }) }),
    /rate-limited/);
  await assert.rejects(
    fetchLichessGames("Hero", 12, { fetchImpl: async () =>
      ({ ok: true, status: 200, text: async () => "" }) }),
    /No rated/);
});

test("lichess engine summary: win% math, gates, phases, coverage", () => {
  assert.equal(lichessWinPct({ eval: 0 }), 50);
  assert.equal(lichessWinPct({ mate: 3 }), 100);
  assert.equal(lichessWinPct({ mate: -2 }), 0);
  const mk = (i) => game({ source: "lichess", game_id: `g${i}`,
    lichess_evals: [{ eval: 0 }, { eval: 0 }, { eval: -400 }, { eval: -400 }],
    lichess_counts: { acpl: 40, blunder: 1, mistake: 0 } });
  assert.equal(lichessEngineSummary([mk(1), mk(2)]), null); // <20 gate
  const games = Array.from({ length: 20 }, (_, i) => mk(i));
  games.push(game({ source: "lichess", game_id: "plain" })); // unanalyzed
  const s = lichessEngineSummary(games);
  assert.equal(s.analyzed_games, 20);
  assert.equal(s.total_games, 21);
  assert.equal(s.player_moves, 40);
  assert.equal(s.blunders, 20); // 0 -> -400cp is a 31pp win% drop
  assert.equal(s.blunders_per_100, 50);
  assert.equal(s.acpl, 200);
  assert.equal(s.phases.opening.blunders_per_100, 50);
  assert.equal(s.lichess_reported.mean_acpl, 40);
  assert.match(s.label, /20 of 21 games/);
});

test("specific opening repair: own-move branch, opponent branch, thin data", () => {
  const mkGames = (choice, result, n, color = "white") =>
    Array.from({ length: n }, (_, i) => game({
      color, result, opening: "Test Opening",
      game_id: `${choice}-${result}-${i}`,
      pgn: `1. d4 d5 2. ${choice} Nf6 3. Nf3 e6 4. e3 c5`,
    }));
  const games = [...mkGames("Nc3", "L", 20), ...mkGames("Nf3", "W", 20)];
  const specific = specificOpeningRepair(games);
  assert.equal(specific.kind, "your-move");
  assert.equal(specific.choice, "2.Nc3");
  assert.equal(specific.alternative, "2.Nf3");
  assert.match(specific.text, /After 1\.d4 d5, your 2\.Nc3 scores 0\.0/);
  assert.match(specific.text, /Prepare 2\.Nf3/);
  const repairs = openingRepairs(
    games.map((g) => ({ ...g, result: g.result })), { minGames: 30 });
  assert.equal(repairs.length, 0); // 50 points/100 overall: not leaking

  const oppGames = [
    ...Array.from({ length: 20 }, (_, i) => game({ result: "L",
      game_id: `opp-a-${i}`, pgn: "1. d4 e5 2. dxe5 d6 3. Nf3 dxe5" })),
    ...Array.from({ length: 20 }, (_, i) => game({ result: "W",
      game_id: `opp-b-${i}`, pgn: "1. d4 e5 2. dxe5 Nc6 3. Nf3 d6" })),
  ];
  const opp = specificOpeningRepair(oppGames);
  assert.equal(opp.kind, "opponent-move");
  assert.equal(opp.choice, "2...d6");
  assert.match(opp.text, /when they play 2\.\.\.d6/);

  assert.equal(specificOpeningRepair(mkGames("Nc3", "L", 5)), null);
  assert.equal(formatMoveSequence(["d4", "d5", "c4", "e6"]),
               "1.d4 d5 2.c4 e6");
});

test("storage: source keying, legacy migration, share/compare source", () => {
  assert.equal(analysisKey("Hero", 12, "UTC"),
               analysisKey("hero", 12, "UTC", "chesscom"));
  assert.notEqual(analysisKey("Hero", 12, "UTC", "lichess"),
                  analysisKey("Hero", 12, "UTC", "chesscom"));
  const s = fakeStorage();
  saveAnalysis(s, entryFixture("hero", "2026-12-01T00:00:00Z", 50));
  saveAnalysis(s, { ...entryFixture("hero", "2026-12-02T00:00:00Z", 55),
                    source: "lichess" });
  const entries = loadAnalyses(s);
  assert.equal(Object.keys(entries).length, 2);
  const sources = Object.values(entries).map((e) => e.source).sort();
  assert.deepEqual(sources, ["chesscom", "lichess"]);
  savePrefs(s, { username: "hero", months: 6, tz: "UTC",
                 source: "lichess" });
  assert.equal(loadPrefs(s).source, "lichess");
  assert.equal(compareSourceFromSearch("?vs=Hero&src=lichess"), "lichess");
  assert.equal(compareSourceFromSearch("?vs=Hero"), "chesscom");
  const archetype = computeArchetype(NIGHT_OWL);
  assert.match(personalityShareText(archetype, null, "Hero", "lichess"),
               /\?vs=Hero&src=lichess/);
  assert.doesNotMatch(personalityShareText(archetype, null, "Hero"),
                      /src=/);
});

test("computeFunStats v0.11: threats, bishop colour, trades (parity)", () => {
  const moved = computeFunStats([funGame(SCHOLARS)]);
  assert.equal(moved.threats.queen.moved_away, 1);
  assert.equal(moved.threats.queen.active_save_pct, 100);
  assert.equal(moved.bishops.light.moves, 1);
  assert.equal(moved.bishop_preference.colour, "light");
  assert.equal(moved.bishop_preference.striking, false);
  assert.equal(moved.bodyguard_piece, null);

  const captured = computeFunStats([funGame(
    "1. e4 e5 2. Qh5 Nc6 3. Nf3 Nf6 4. d3 Nxh5 *", { result: "D" })]);
  assert.equal(captured.threats.queen.captured_next, 1);
  assert.equal(captured.threats.queen.survival_pct, 0);
  assert.equal(captured.given_away_undefended_share.queen, 100);

  const defended = computeFunStats([funGame(
    "1. e4 e5 2. Qh5 Nf6 3. g4 *", { result: "D" })]);
  assert.equal(defended.threats.queen.defended, 1);

  const ignored = computeFunStats([funGame(
    "1. e4 e5 2. Qh5 Nf6 3. d3 d6 *", { result: "D" })]);
  assert.equal(ignored.threats.queen.ignored_survived, 1);
  assert.equal(ignored.threats.queen.active_save_pct, 0);
  assert.equal(ignored.threats.queen.survival_pct, 100);

  const many = computeFunStats(
    Array.from({ length: 30 }, () => funGame(SCHOLARS)));
  assert.equal(many.bodyguard_piece.piece, "queen");
  assert.equal(many.bodyguard_piece.threats, 30);
  assert.ok(many.cards.some((c) => c.id === "bodyguard"));

  const dark = computeFunStats([funGame(
    "1. d4 d5 2. Bg5 Nf6 *", { result: "D" })]);
  assert.equal(dark.bishops.dark.moves, 1);
  assert.equal(dark.bishop_preference.colour, "dark");

  const level = computeFunStats([funGame(
    "1. e4 d5 2. exd5 Qxd5 *", { result: "D" })]);
  assert.equal(level.trades.trades, 1);
  assert.equal(level.trades.net_material, 0);
  assert.equal(level.trades.by_state.level.trades, 1);

  const bad = computeFunStats([funGame(
    "1. e4 e5 2. Bc4 d6 3. Bxf7+ Kxf7 *", { result: "D" })]);
  assert.equal(bad.trades.net_material, -2);
  assert.equal(bad.trades.avg_net_per_trade, -2);
  assert.equal(bad.bishops.light.given_away, 1);
  assert.equal(bad.given_away_undefended_share.bishop, 100);

  const ahead = computeFunStats([funGame(
    "1. e4 d5 2. exd5 c6 3. dxc6 Nxc6 *", { result: "D" })]);
  assert.equal(ahead.trades.by_state.ahead.trades, 1);

  const pawn = computeFunStats([funGame(
    "1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. Bc4 b5 5. Nf3 bxc4 *",
    { result: "D" })]);
  assert.equal(pawn.trades.bishop_captured_by_knight_pawn, 1);
  assert.equal(pawn.threats.bishop.captured_next, 1);

  assert.equal(pieceCoachingTip({ trades: 5 }), null);
  const neg = pieceCoachingTip({ trades: 25, net_material: -10,
    material_captured: 50, material_lost: 60,
    avg_net_per_trade: -0.4, bishop_captured_by_knight_pawn: 12,
    bishop_captured_by_knight_pawn_pct: 60 });
  assert.equal(neg.id, "trade_paid");
  assert.match(neg.headline, /make sure you are paid/);
  assert.match(neg.detail, /Smirnov/);
  assert.equal(pieceCoachingTip({ trades: 25, net_material: 10,
    material_captured: 60, material_lost: 50,
    avg_net_per_trade: 0.4, bishop_captured_by_knight_pawn: 0,
    bishop_captured_by_knight_pawn_pct: 0 }).id, "trade_paid_well");
});

test("computeFunStats v0.11: favorite child bishop vs knight", () => {
  const knightSaved = "1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. d4 Nf6 5. Nf3 c6 6. Bc4 b5 7. Bb3 b4 8. Ne2 *";
  const bishopPawn = "1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5 4. Bc4 b5 5. Nf3 bxc4 *";
  const s = computeFunStats([
    ...Array.from({ length: 30 }, () => funGame(knightSaved, { result: "D" })),
    ...Array.from({ length: 30 }, () => funGame(bishopPawn, { result: "D" })),
  ]);
  assert.equal(s.minor_piece_preference.favorite, "knight");
  assert.equal(s.minor_piece_preference.knight.active_save_pct, 100);
  assert.equal(s.minor_piece_preference.bishop.active_save_pct, 50);
  const card = s.cards.find((c) => c.id === "favorite-child");
  assert.match(card.headline, /favorite child/);
  assert.match(card.detail, /worth the same/);
  // Share card uses the short headline: both percentages, fits one line.
  assert.ok(card.short_headline);
  assert.match(card.short_headline, /100%/);
  assert.match(card.short_headline, /50%/);
  assert.ok(card.short_headline.length <= 54,
            card.short_headline);
});

/* Section navigation (v0.12): order, scrollspy pick, nav markup. */
test("dashboard sections match render order", () => {
  assert.deepEqual(DASHBOARD_SECTIONS.map((s) => s.id), [
    "section-coach", "section-warrior", "section-personality",
    "section-drills", "section-repairs", "section-week",
    "section-numbers",
  ]);
  assert.deepEqual(DASHBOARD_SECTIONS.map((s) => s.label), [
    "Coach", "Warrior", "Personality", "Drills", "Repairs",
    "Your week", "Numbers",
  ]);
});

test("pickActiveSectionId: first visible in order, else previous", () => {
  assert.equal(
    pickActiveSectionId(new Set(["section-drills", "section-coach"])),
    "section-coach");
  assert.equal(
    pickActiveSectionId(["section-numbers", "section-week"],
                        "section-coach"),
    "section-week");
  assert.equal(pickActiveSectionId(new Set(), "section-drills"),
               "section-drills");
  assert.equal(pickActiveSectionId([], null), null);
  assert.equal(pickActiveSectionId(null, "section-coach"),
               "section-coach");
});

test("sectionNavHtml: links, one aria-current, availability filter", () => {
  const html = sectionNavHtml("section-drills");
  assert.match(html, /<nav id="section-nav"/);
  assert.match(html, /aria-label="Dashboard sections"/);
  for (const s of DASHBOARD_SECTIONS) {
    assert.match(html, new RegExp(`href="#${s.id}"`));
    assert.match(html, new RegExp(`data-section-link="${s.id}"`));
  }
  assert.equal((html.match(/aria-current="true"/g) || []).length, 1);
  assert.match(html, /data-section-link="section-drills" class="active"/);
  const noWarrior = sectionNavHtml("section-coach",
    DASHBOARD_SECTIONS.map((s) => s.id)
      .filter((id) => id !== "section-warrior"));
  assert.doesNotMatch(noWarrior, /section-warrior/);
  assert.match(noWarrior, /data-section-link="section-coach" class="active"/);
});

/* v0.13 specificity pass */
import { isPlaceholderOpening, focusCandidates, orderStarterDrills,
         cardDistinctiveness } from "../../docs/app.js";

function specSummaryFixture({ overall, dayparts = [], openings = [],
                          colors = [], timeClasses = [], after = [],
                          terminations = [], accuracy = null,
                          accuracyGames = 0 }) {
  const row = (label, n, score, residual) => ({
    label, n, wins: Math.round(n * score / 100), draws: 0,
    losses: n - Math.round(n * score / 100), score_pct: score,
    expected_pct: residual == null ? null : score - residual,
    residual_pp: residual, ci_low: score - 5, ci_high: score + 5,
    small_sample: n < 30 });
  return { games: overall.n, mean_player_accuracy: accuracy,
    accuracy_games: accuracyGames,
    sections: {
      overall: [row("all games", overall.n, overall.score,
                    overall.residual)],
      by_daypart_vs_expected: dayparts.map((d) => row(...d)),
      by_opening: openings.map((d) => row(...d)),
      by_color: colors.map((d) => row(...d)),
      by_time_class: timeClasses.map((d) => row(...d)),
      after_previous: after.map((d) => row(...d)),
      by_termination: terminations.map(([label, wins, losses]) => ({
        label, n: wins + losses, wins, draws: 0, losses,
        score_pct: 0, expected_pct: null, residual_pp: null })),
    } };
}

test("v0.13 placeholder openings never named", () => {
  assert.ok(isPlaceholderOpening("Undefined"));
  assert.ok(isPlaceholderOpening("unknown"));
  assert.ok(!isPlaceholderOpening("London System"));
  const s = specSummaryFixture({
    overall: { n: 500, score: 62, residual: 0 },
    openings: [["Undefined", 65, 61.5, -1.7],
               ["London System", 80, 58, 6]] });
  const coach = coachSummary(s);
  assert.ok(!JSON.stringify(coach).includes("Undefined"));
  assert.ok(coach.strengths.some((x) => x.title.includes("London")));
});

test("v0.13 focus is impact-ranked with runner-up", () => {
  // Worst residual window is small; big window leak has more impact.
  const s = specSummaryFixture({
    overall: { n: 1400, score: 51, residual: 1 },
    dayparts: [["19:00-23:00", 105, 45, -4.2],
               ["02:00-06:00", 470, 49, -1.4],
               ["15:00-19:00", 120, 62, 11]],
    openings: [["Englund Gambit", 43, 37, -12.4]] });
  const cands = focusCandidates(s);
  assert.equal(cands[0].key, "02:00-06:00");
  const coach = coachSummary(s);
  assert.match(coach.focus.title, /02:00-06:00/);
  assert.equal(coach.focus.runnerUp.key, "Englund Gambit");
  assert.match(coach.focus.evidence, /Runner-up leak/);
});

test("v0.13 elite accuracy earns a strength, noise focus gated", () => {
  const s = specSummaryFixture({
    overall: { n: 1500, score: 85, residual: -0.5 },
    dayparts: [["02:00-06:00", 103, 90, -2.7],
               ["15:00-19:00", 131, 95, 2.1]],
    accuracy: 87.5, accuracyGames: 1500 });
  const coach = coachSummary(s);
  assert.ok(coach.strengths.some((x) => /elite/.test(x.title)));
  assert.ok(!coach.focus || !/02:00/.test(coach.focus.title));
});

test("v0.13 residual repairs for strong players", () => {
  const mk = (opening, result, pr, orr) => ({
    opening, result, color: "black", player_rating: pr,
    opponent_rating: orr, termination: "resigned",
    end_time_ms: 0, game_id: "https://example.com/g", pgn: "" });
  const games = [];
  for (let i = 0; i < 40; i++) {
    games.push(mk("Englund Gambit", i < 20 ? "W" : "L", 2400, 2000));
  }
  for (let i = 0; i < 200; i++) {
    games.push(mk("London System", i < 130 ? "W" : "L", 2200, 2200));
  }
  const repairs = openingRepairs(games);
  assert.equal(repairs[0].name, "Englund Gambit");
  assert.ok(repairs[0].pointsPer100 >= 50);
  assert.equal(repairs[0].belowStandard, true);
  assert.match(repairs[0].whatIsHappening, /below your own standard/);
});

test("v0.13 drills order by principle", () => {
  const king = orderStarterDrills("king_safety_first");
  assert.equal(king[0].id, "fork-threat-queen-king");
  assert.equal(king.length, STARTER_DRILLS.length);
  const fork = orderStarterDrills("opponent_threat_check");
  assert.equal(fork[0].motif, "fork");
  assert.notDeepEqual(king.map((d) => d.id), fork.map((d) => d.id));
});

test("v0.13 progress v2 tracks focus, target, axes, emerging", () => {
  const prev = specSummaryFixture({
    overall: { n: 1000, score: 50, residual: 0 },
    dayparts: [["02:00-06:00", 400, 45, -5],
               ["15:00-19:00", 200, 55, 5]],
    openings: [["Englund Gambit", 40, 37, -12]] });
  const curr = specSummaryFixture({
    overall: { n: 1100, score: 52, residual: 1 },
    dayparts: [["02:00-06:00", 420, 50, 0],
               ["15:00-19:00", 210, 56, 5]],
    openings: [["Englund Gambit", 50, 46, -6],
               ["Slav Defense", 60, 38, -14]] });
  const delta = progressDelta(prev, curr, {
    previousFocus: focusCandidates(prev)[0],
    previousTarget: { name: "Englund Gambit", from: 37, goal: 42 },
    previousAxes: { resilience: { score: 60 } },
    currentAxes: { resilience: { score: 66 } },
    previousStrengths: ["Losses don't tilt you"],
    currentStrengths: [],
  });
  const text = delta.lines.join("\n");
  assert.match(text, /Previous focus/);
  assert.match(text, /Target hit/);
  assert.match(text, /Warrior shift: Resilience 60 → 66/);
  assert.match(text, /New leak emerging: Slav Defense/);
  assert.match(text, /No longer clearing the strength bar/);
  assert.match(delta.note, /Periods overlap/);
});
