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
  bucket,
  daypart,
  fetchUserGames,
  normalizeGame,
  openingFromHeaders,
  round1,
  sessionPositions,
  wilsonCi,
} from "../../docs/app.js";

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
