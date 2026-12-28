const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMatches } = require("../lib/matches.js");
const { openStore } = require("../lib/store.js");

const HOUR = 60 * 60 * 1000;
const START = Date.parse("2026-12-28T12:00:00Z");
const team = (id) => ({ id, name: `Team ${id} FC`, shortName: `Team ${id}`, tla: `T${id}` });
const match = (id, extra = {}) => ({
  id, utcDate: "2026-12-01T20:00:00Z", status: "FINISHED", matchday: 1, stage: "REGULAR_SEASON",
  season: { startDate: "2026-08-01" }, competition: { code: "PPL", name: "Primeira Liga", type: "LEAGUE" },
  homeTeam: team(1), awayTeam: team(2),
  score: { halfTime: { home: 0, away: 0 }, fullTime: { home: 2, away: 1 } }, ...extra,
});
const finished = (from, count) => Array.from({ length: count }, (_, i) => match(from + i));
const coming = (id, utcDate) => match(id, { utcDate, status: "TIMED", score: { fullTime: { home: null, away: null } } });

// api: path -> matches, or an Error to throw. clock.time can be moved by the test.
function setup(t, api, store = openStore(":memory:")) {
  const calls = [];
  const clock = { time: START };
  const get = async (apiPath) => {
    calls.push(apiPath);
    const answer = api[apiPath] ?? [];
    if (answer instanceof Error) throw answer;
    return { matches: answer };
  };
  t.after(() => store.close());
  return { calls, clock, store, api, ...createMatches({ store, get, now: () => clock.time }) };
}
const CURRENT = "/competitions/PPL/matches";

test("saving a season again updates it without duplicates and drops removed games", (t) => {
  const { store } = setup(t, {});
  store.saveSeason("PPL", 2026, [coming(1, "2026-12-28T20:00:00Z"), match(2)], { time: 1, isCurrent: true });
  store.saveSeason("PPL", 2025, [match(9)], { time: 1 });
  store.saveSeason("PPL", 2026, [match(1, { utcDate: "2026-12-28T20:00:00Z" })], { time: 2, isCurrent: true });
  const saved = store.seasonMatches("PPL", 2026);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, "FINISHED");
  assert.deepEqual(saved[0].score.fullTime, { home: 2, away: 1 });
  assert.equal(store.seasonMatches("PPL", 2025).length, 1);
  assert.equal(store.syncedAt("PPL/2026"), 2);
});

test("an old copy of a match does not undo a newer result", (t) => {
  const { store } = setup(t, {});
  const save = (m) => store.saveSeason("PPL", 2026, [m], { time: 1, isCurrent: true });
  const status = () => store.seasonMatches("PPL", 2026)[0].status;
  save(match(1, { lastUpdated: "2026-12-28T20:45:00Z" }));
  save({ ...coming(1, "2026-12-01T20:00:00Z"), lastUpdated: "2026-12-28T14:00:00Z" });
  assert.equal(status(), "FINISHED");
  save({ ...coming(1, "2026-12-01T20:00:00Z"), lastUpdated: "2026-12-28T21:00:00Z" });
  assert.equal(status(), "TIMED"); // a newer correction is still taken
});

test("a save that fails halfway changes nothing", (t) => {
  const { store } = setup(t, {});
  store.saveSeason("PPL", 2026, [match(1)], { time: 1, isCurrent: true });
  assert.throws(() => store.saveSeason("PPL", 2026, [match(2), match(3, { utcDate: null })], { time: 2, isCurrent: true }));
  assert.deepEqual(store.seasonMatches("PPL", 2026).map((m) => m.id), [1]);
  assert.equal(store.syncedAt("PPL/2026"), 1);
});

test("the current season is asked for again during games, when a result is due, or once a day", async (t) => {
  const app = setup(t, { [CURRENT]: [...finished(1, 15), coming(50, "2026-12-28T20:00:00Z"), coming(51, "2027-01-10T20:00:00Z")] });
  const callsAt = async (hours) => { app.clock.time = START + hours * HOUR; await app.loadCompetition("PPL"); return app.calls.length; };
  assert.equal(await callsAt(0), 1);
  assert.equal(await callsAt(7.9), 1);   // nothing has started
  assert.equal(await callsAt(8), 2);     // the 20:00 game kicks off
  assert.equal(await callsAt(8.01), 2);  // asked less than a minute ago
  assert.equal(await callsAt(8.02), 3);
  assert.equal(await callsAt(11.1), 4);  // still no result long after the end
  assert.equal(await callsAt(11.2), 4);  // so it slows down to every 10 minutes
  app.api[CURRENT][15] = match(50, { utcDate: "2026-12-28T20:00:00Z" });
  assert.equal(await callsAt(11.5), 5);
  assert.equal(await callsAt(30), 5);    // the result is in
  assert.equal(await callsAt(36), 6);    // daily check
});

test("past seasons are fetched once, even after a restart", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "bet-analyst-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, "nested", "test.db");
  const api = { [CURRENT]: finished(1, 15) };
  [2023, 2024, 2025].forEach((year) => { api[`${CURRENT}?season=${year}`] = finished(year * 100, 3); });

  await t.test("first run", async (t2) => {
    const app = setup(t2, api, openStore(file));
    assert.deepEqual((await app.loadSeasons("PPL")).map((s) => [s.season, s.matches.length]), [[2023, 3], [2024, 3], [2025, 3], [2026, 15]]);
    assert.equal(app.calls.length, 4);
  });
  await t.test("after a restart", async (t2) => {
    const app = setup(t2, {}, openStore(file));
    app.clock.time = START + 5 * HOUR;
    assert.equal((await app.loadSeasons("PPL")).length, 4);
    assert.equal(app.calls.length, 0);
  });
});

test("an empty answer for a past season is not taken as final", async (t) => {
  const app = setup(t, { [CURRENT]: finished(1, 15) });
  await app.loadSeasons("PPL");
  app.api[`${CURRENT}?season=2025`] = finished(100, 3);
  assert.equal((await app.loadSeasons("PPL"))[2].matches.length, 3);
});

test("stored matches are used when football-data.org fails", async (t) => {
  const app = setup(t, { [CURRENT]: finished(1, 15) });
  await app.loadCompetition("PPL");
  app.api[CURRENT] = new Error("No connection.");
  app.clock.time = START + 48 * HOUR;
  const answer = await app.loadCompetition("PPL");
  assert.equal(answer.matches.length, 15);
  assert.equal(answer.updatedAt, new Date(START).toISOString());
  assert.match(answer.notice, /stored results.*No connection/);
});

test("a new season is picked up and the old one is kept", async (t) => {
  const app = setup(t, { [CURRENT]: finished(1, 15) });
  await app.loadCompetition("PPL");
  app.clock.time = Date.parse("2027-08-20T12:00:00Z");
  app.api[CURRENT] = [match(900, { season: { startDate: "2027-08-06" }, utcDate: "2027-08-10T20:00:00Z" })];
  const answer = await app.loadCompetition("PPL");
  assert.deepEqual(answer.matches.map((m) => m.id), [900]);
  assert.equal(answer.history.length, 15);
});
