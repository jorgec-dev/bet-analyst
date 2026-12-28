const test = require("node:test");
const assert = require("node:assert/strict");
global.window = global;
require("../js/bets.js");
const { betSets, combinedSets, roundGames, nextMatchday, MIN_ODDS, MIN_RISKY_ODDS } = global.BetAnalyst.bets;

let id = 0;
const fixture = (home, draw, extra = {}) => ({
  match: {
    id: ++id, matchday: 1, utcDate: "2027-01-02T20:00:00Z",
    homeTeam: { id: id * 10, name: `Home ${id}` }, awayTeam: { id: id * 10 + 1, name: `Away ${id}` }, ...extra,
  },
  prediction: { home, draw, away: 1 - home - draw, grid: [[0, 1 - home - draw, 0], [home / 2, draw, 0], [0, home / 2, 0]] },
});
const round = (extra) => [[.7, .2], [.6, .25], [.5, .25], [.45, .3], [.4, .3], [.35, .3], [.2, .25]].map(([h, d]) => fixture(h, d, extra));

test("makes the six sets with one bet per game", () => {
  const { games, sets } = betSets(round(), 1);
  assert.equal(games, 7);
  assert.deepEqual(sets.map((s) => s.bets.length), [1, 2, 5, 2, 3, 3]);
  for (const { bets, chance } of sets) {
    assert.equal(new Set(bets.map((b) => b.match.id)).size, bets.length);
    assert.ok(Math.abs(bets.reduce((t, b) => t * b.chance, 1) - chance) < 1e-12);
  }
  const [single, double, five, risky, goals, safe] = sets;
  assert.ok(safe.bets.every((b) => ["1X", "X2"].includes(b.pick)));
  assert.ok(safe.chance > 0.9 * 0.85 * 0.75 - 1e-12, "shorter odds than in the other sets are allowed");
  assert.ok(goals.bets.every((b) => /^[123]\+$/.test(b.pick) && 1 / b.chance >= MIN_ODDS));
  assert.equal(single.bets[0], five.bets[0]);
  assert.equal(double.bets[1], five.bets[1]);
  assert.ok(five.bets.every((b, i) => 1 / b.chance >= MIN_ODDS && (!i || b.chance <= five.bets[i - 1].chance)));
  assert.ok(risky.bets.every((b) => 1 / b.chance >= MIN_RISKY_ODDS && ["1", "X", "2"].includes(b.pick)));
});

test("a set without enough games stays empty", () => {
  const { sets } = betSets(round().slice(0, 2), 1);
  assert.deepEqual(sets.map((s) => s.bets.length), [1, 2, 0, 2, 0, 0]);
  assert.equal(sets[2].chance, null);
  assert.ok(betSets([], 1).sets.every((s) => !s.bets.length));
});

test("leaves out other matchdays, unrated games and games moved to another month", () => {
  const moved = fixture(.7, .2, { utcDate: "2027-03-02T20:00:00Z" });
  const fixtures = [...round(), moved, { ...fixture(.7, .2), prediction: null }, fixture(.7, .2, { matchday: 2 })];
  const { games, sets } = betSets(fixtures, 1);
  assert.equal(games, 7);
  assert.ok(sets.every((s) => s.bets.every((b) => b.match.id !== moved.match.id)));
});

test("the next matchday is the first one with enough games left", () => {
  const postponed = fixture(.5, .3, { matchday: 11, utcDate: "2026-12-30T20:00:00Z" });
  const next = round({ matchday: 17 });
  const later = round({ matchday: 18, utcDate: "2027-01-09T20:00:00Z" });
  assert.equal(nextMatchday([postponed, ...later, ...next]), 17);
  assert.equal(nextMatchday([postponed]), 11);
  assert.equal(nextMatchday([]), null);
});

test("a round is each team's next game within a week", () => {
  const first = fixture(.5, .3);
  const sameTeamAgain = fixture(.5, .3, { homeTeam: first.match.homeTeam, utcDate: "2027-01-05T20:00:00Z" });
  const other = fixture(.5, .3, { matchday: 9, utcDate: "2027-01-06T20:00:00Z" });
  const later = fixture(.5, .3, { utcDate: "2027-01-20T20:00:00Z" });
  assert.deepEqual(roundGames([later, other, sameTeamAgain, first]), [first, other]);
});

test("makes the ten combined sets", () => {
  const fixtures = [...round(), ...round({ matchday: 9 })];
  const top = [fixtures[0].match.homeTeam.id, fixtures[1].match.homeTeam.id, 999999];
  const { sets } = combinedSets(fixtures, top);
  assert.deepEqual(sets.map((s) => [s.key, s.bets.length]), [["single", 1], ["double", 2], ["five", 5], ["risky", 2],
    ["three", 3], ["ten", 10], ["risky10", 10], ["topGoals", 2], ["safe", 3], ["safe10", 10]]);
  assert.equal(new Set(sets[9].bets.map((b) => b.match.id)).size, 10);
  assert.deepEqual(new Set(sets[7].bets.map((b) => b.team.id)), new Set(top.slice(0, 2)));
});

test("two teams from one game are not treated as separate bets", () => {
  const one = fixture(.5, .3);
  const { bets, chance } = combinedSets([one], [one.match.homeTeam.id, one.match.awayTeam.id]).sets[7];
  // Home scores in 1-0, 1-1 and 2-1; away in 0-1, 1-1 and 2-1.
  assert.equal(bets.length, 2);
  const [h, a] = [bets.find((b) => b.team === one.match.homeTeam), bets.find((b) => b.team === one.match.awayTeam)];
  const both = one.prediction.grid.flatMap((row, x) => row.filter((_, y) => h.wins(x, y) && a.wins(x, y))).reduce((t, p) => t + p, 0);
  assert.ok(Math.abs(chance - both) < 1e-12);
  assert.ok(Math.abs(chance - h.chance * a.chance) > 0.01);
});
