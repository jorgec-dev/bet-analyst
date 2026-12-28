const test = require("node:test");
const assert = require("node:assert/strict");
global.window = global;
require("../js/dummy-data.js");
require("../js/model.js");
const { analyse } = global.BetAnalyst.model;

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const team = (id) => ({ id, name: `T${id}`, tla: `T${id}` });
const game = (home, away, h, a, extra = {}) => ({
  utcDate: "2026-01-01T15:00:00Z", status: "FINISHED", matchday: 1,
  homeTeam: team(home), awayTeam: team(away), score: { fullTime: { home: h, away: a } }, ...extra,
});
const upcoming = game(1, 2, null, null, { status: "TIMED", utcDate: "2999-01-01T15:00:00Z" });
const predictAfter = (games) =>
  analyse({ competition: { code: "X", type: "LEAGUE" }, matches: [...games, upcoming] }).fixtures[0].prediction;
const repeat = (n, ...args) => Array.from({ length: n }, () => game(...args));

test("chances always add up", async () => {
  const { fixtures } = analyse(await global.BetAnalyst.dummyData.getMatches());
  assert.equal(fixtures.length, 10);
  for (const { prediction: p } of fixtures) {
    close(p.home + p.draw + p.away, 1);
    close(p.grid.flat().reduce((a, b) => a + b), 1);
    assert.ok(p.grid.flat().every((x) => x >= 0 && x <= 1));
  }
});

test("average teams get league-average goals", () => {
  // Every game 2-2, so both teams are exactly average.
  const p = predictAfter(repeat(16, 1, 2, 2, 2));
  close(p.expected.home, 2);
  close(p.expected.away, 2);
});

test("extreme records stay sensible", () => {
  const p = predictAfter([...repeat(8, 1, 3, 9, 0), ...repeat(8, 3, 1, 0, 9), ...repeat(8, 2, 4, 0, 9), ...repeat(8, 4, 2, 9, 0)]);
  assert.ok(p.expected.away > 0 && p.home > p.draw && p.home > p.away && p.home < 1);
  const goalless = predictAfter(repeat(16, 1, 2, 0, 0));
  assert.ok(Object.values(goalless.expected).every(Number.isFinite));
  close(goalless.home + goalless.draw + goalless.away, 1);
});

test("no odds with fewer than 15 games", () => {
  assert.equal(predictAfter(repeat(14, 1, 2, 1, 0)), null);
  assert.notEqual(predictAfter(repeat(15, 1, 2, 1, 0)), null);
});
