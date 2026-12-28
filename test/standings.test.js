const test = require("node:test");
const assert = require("node:assert/strict");
global.window = global;
require("../js/standings.js");
const { leagueTable, tableGames } = global.BetAnalyst.standings;

const team = (name) => ({ id: name, name });
const game = (home, away, h, a, extra = {}) => ({
  utcDate: "2026-09-01T20:00:00Z", status: "FINISHED",
  homeTeam: team(home), awayTeam: team(away), score: { fullTime: { home: h, away: a } }, ...extra,
});

test("adds up results and ignores games without a final score", () => {
  const rows = leagueTable([
    game("A", "B", 3, 1), game("B", "A", 2, 2), game("A", "C", 0, 1, { status: "AWARDED" }),
    game("A", "C", 1, 0, { status: "IN_PLAY" }), game("C", "D", null, null, { status: "TIMED" }),
  ]);
  const { team: _, recent, ...a } = rows.find((r) => r.team.id === "A");
  assert.deepEqual(a, { position: 1, played: 3, wins: 1, draws: 1, losses: 1, scored: 5, conceded: 4, difference: 1, points: 4 });
  assert.deepEqual(recent, ["W", "D", "L"]);
  assert.equal(rows.find((r) => r.team.id === "D").played, 0);
});

test("teams level on points are split by goal difference, then goals scored", () => {
  const rows = leagueTable([game("A", "X", 1, 0), game("B", "Y", 3, 2), game("C", "Z", 4, 0)]);
  assert.deepEqual(rows.slice(0, 3).map((r) => r.team.id), ["C", "B", "A"]);
});

test("form is the last five results by date", () => {
  const games = Array.from({ length: 7 }, (_, i) =>
    game("A", "B", i === 6 ? 0 : 1, i === 6 ? 1 : 0, { utcDate: `2026-09-0${i + 1}T20:00:00Z` }));
  assert.deepEqual(leagueTable(games.reverse())[0].recent, ["W", "W", "W", "W", "L"]);
});

test("a cup table counts only the league phase", () => {
  const games = [game("A", "B", 1, 0, { stage: "LEAGUE_STAGE" }), game("A", "C", 1, 0, { stage: "FINAL" }), game("A", "D", 1, 0)];
  assert.deepEqual(tableGames({ type: "CUP" }, games), [games[0]]);
  assert.deepEqual(tableGames({ type: "LEAGUE" }, games), games);
});
