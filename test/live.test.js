const test = require("node:test");
const assert = require("node:assert/strict");
global.window = global;
require("../js/live.js");
const { liveGames, nextGame, refreshDelay } = global.BetAnalyst.live;

const MINUTE = 60 * 1000;
const NOW = Date.parse("2026-12-28T21:00:00Z");
const game = (id, status, minutesAgo) => ({ id, status, utcDate: new Date(NOW - minutesAgo * MINUTE).toISOString() });

test("lists only games under way, earliest first", () => {
  const live = liveGames([
    game(1, "IN_PLAY", 15), game(2, "PAUSED", 50), game(3, "FINISHED", 100), game(4, "TIMED", -30),
    game(5, "TIMED", 2), game(6, "POSTPONED", 10), game(7, "SCHEDULED", 10), game(8, "IN_PLAY", 600),
  ], NOW);
  assert.deepEqual(live.map((g) => [g.match.id, g.label]),
    [[2, "Half-time"], [1, "In play"], [5, "Waiting for the first update"]]);
});

test("looks again every minute during games, and at the next kick-off", () => {
  assert.equal(refreshDelay([game(1, "IN_PLAY", 15), game(2, "TIMED", -5)], NOW), MINUTE);
  assert.equal(refreshDelay([game(2, "TIMED", -5), game(3, "TIMED", -90)], NOW), 5 * MINUTE + 1000);
  assert.equal(refreshDelay([game(3, "TIMED", -90)], NOW), 30 * MINUTE);
  assert.equal(refreshDelay([], NOW), 30 * MINUTE);
  assert.equal(nextGame([game(3, "TIMED", -90), game(2, "SCHEDULED", -5)], NOW).id, 2);
  assert.equal(nextGame([game(1, "FINISHED", 90)], NOW), null);
});
