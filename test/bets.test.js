const test = require("node:test");
const assert = require("node:assert/strict");
global.window = global;
require("../js/bets.js");
const { betSets, nextMatchday, MIN_ODDS, MIN_RISKY_ODDS } = global.BetAnalyst.bets;

let id = 0;
const fixture = (home, draw, extra = {}) => ({
  match: {
    id: ++id, matchday: 1, utcDate: "2027-01-02T20:00:00Z",
    homeTeam: { id: id * 10, name: `Home ${id}` }, awayTeam: { id: id * 10 + 1, name: `Away ${id}` }, ...extra,
  },
  prediction: { home, draw, away: 1 - home - draw },
});
const round = (extra) => [[.7, .2], [.6, .25], [.5, .25], [.45, .3], [.4, .3], [.35, .3], [.2, .25]].map(([h, d]) => fixture(h, d, extra));

test("makes the four sets with one bet per game", () => {
  const { games, sets } = betSets(round(), 1);
  assert.equal(games, 7);
  assert.deepEqual(sets.map((s) => s.bets.length), [1, 2, 5, 2]);
  for (const { bets, chance } of sets) {
    assert.equal(new Set(bets.map((b) => b.match.id)).size, bets.length);
    assert.ok(Math.abs(bets.reduce((t, b) => t * b.chance, 1) - chance) < 1e-12);
  }
  const [single, double, five, risky] = sets;
  assert.equal(single.bets[0], five.bets[0]);
  assert.equal(double.bets[1], five.bets[1]);
  assert.ok(five.bets.every((b, i) => 1 / b.chance >= MIN_ODDS && (!i || b.chance <= five.bets[i - 1].chance)));
  assert.ok(risky.bets.every((b) => 1 / b.chance >= MIN_RISKY_ODDS && ["1", "X", "2"].includes(b.pick)));
});

test("a set without enough games stays empty", () => {
  const { sets } = betSets(round().slice(0, 2), 1);
  assert.deepEqual(sets.map((s) => s.bets.length), [1, 2, 0, 2]);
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
