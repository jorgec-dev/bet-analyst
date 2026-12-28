const test = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("../server.js");
const { createClient } = require("../lib/api.js");
const { createMatches } = require("../lib/matches.js");
const { openStore } = require("../lib/store.js");

const KEY = "test-key";
const NOW = Date.parse("2026-12-28T12:00:00Z");
const team = (id) => ({ id, name: `Team ${id} FC`, shortName: `Team ${id}`, tla: `T${id}` });
let nextId = 1;
const match = (home, away, extra = {}) => ({
  id: nextId++, utcDate: "2026-01-01T15:00:00Z", status: "FINISHED", matchday: 1,
  season: { startDate: "2026-08-01" }, competition: { code: "PL", type: "LEAGUE" },
  homeTeam: team(home), awayTeam: team(away),
  score: { fullTime: { home: 1, away: 0 } }, ...extra,
});
const many = (n, ...args) => Array.from({ length: n }, () => match(...args));

// routes: [path fragment, status, body]; the first fragment found in the URL wins.
async function run(t, routes, { apiKey = KEY, perMinute, grace, enabled = ["PPL", "PD", "PL", "SA", "CL", "EL"] } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, key: init.headers["X-Auth-Token"] });
    const [, status, body] = routes.find(([part]) => url.includes(part)) ?? [null, 404, {}];
    return new Response(JSON.stringify(body), { status, headers: { "X-RequestCounter-Reset": "23" } });
  };
  const store = openStore(":memory:");
  const matches = createMatches({ store, get: createClient({ apiKey, fetch, perMinute }), now: () => NOW, grace });
  const server = createServer({ matches, enabled });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); store.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { calls, get: async (p) => { const r = await globalThis.fetch(base + p); return { status: r.status, text: await r.text() }; } };
}
const league = async (app) => { const r = await app.get("/api/matches?league=PL"); return { ...r, body: JSON.parse(r.text) }; };

test("a full season needs one request, is cached and never exposes the key", async (t) => {
  const app = await run(t, [["/competitions/PL/matches", 200, { competition: { name: "Premier League" }, matches: many(15, 1, 2) }]]);
  const first = await league(app);
  await league(app);
  assert.equal(first.status, 200);
  assert.equal(first.body.matches.length, 15);
  assert.equal(first.body.matches[0].homeTeam.name, "Team 1");
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].key, KEY);
  assert.ok(!first.text.includes(KEY));
});

test("a young season is topped up from last season, then from the team's other league games", async (t) => {
  const app = await run(t, [
    ["season=2025", 200, { matches: many(12, 1, 9) }],
    ["/teams/2/", 200, { matches: [...many(12, 2, 8, { competition: { code: "ELC", type: "LEAGUE" } }), match(2, 8, { competition: { code: "FAC", type: "CUP" } })] }],
    ["/competitions/PL/matches", 200, { matches: many(3, 1, 2) }],
  ]);
  const { body } = await league(app);
  assert.equal(app.calls.length, 3);
  assert.equal(body.history.length, 24); // the cup game is left out
  assert.equal(body.notice, null);
});

test("refused history still returns the season, with a notice", async (t) => {
  const app = await run(t, [
    ["season=2025", 403, { message: "Restricted." }],
    ["/teams/", 403, { message: "Restricted." }],
    ["/competitions/PL/matches", 200, { matches: many(3, 1, 2) }],
  ]);
  const { status, body } = await league(app);
  assert.equal(status, 200);
  assert.match(body.notice, /Older results are missing for 2 teams.*plan/);
  const before = app.calls.length;
  await league(app);
  assert.equal(app.calls.length, before); // refusals are remembered
});

test("play-off scores use the 90 minutes", async (t) => {
  const score = { regularTime: { home: 1, away: 1 }, fullTime: { home: 6, away: 5 } };
  const app = await run(t, [["/competitions/PL/matches", 200, { matches: many(15, 1, 2, { score }) }]]);
  assert.deepEqual((await league(app)).body.matches[0].score.fullTime, { home: 1, away: 1 });
});

test("errors are explained", async (t) => {
  const limited = await league(await run(t, [["/competitions", 429, {}]]));
  assert.equal(limited.status, 429);
  assert.match(limited.body.error, /23 seconds/);
  const refused = await league(await run(t, [["/competitions", 400, { message: "Your API token is invalid." }]]));
  assert.match(refused.body.error, /token is invalid/);
  const missing = await run(t, [], { apiKey: "" });
  assert.match((await league(missing)).body.error, /No API key/);
  assert.equal(missing.calls.length, 0);
  const badKey = await league(await run(t, [], { apiKey: "secret key" }));
  assert.equal(badKey.status, 503);
  assert.ok(!badKey.text.includes("secret"));
  assert.equal((await missing.get("/api/matches?league=../teams")).status, 400);
});

test("only the enabled leagues are offered and loaded", async (t) => {
  const app = await run(t, [["/competitions/", 200, { matches: many(15, 1, 2) }]], { enabled: ["PPL"] });
  assert.deepEqual(JSON.parse((await app.get("/api/leagues")).text), [{ code: "PPL", name: "Primeira Liga", country: "Portugal" }]);
  assert.equal((await app.get("/api/matches?league=PPL")).status, 200);
  assert.equal((await app.get("/api/matches?league=PL")).status, 400);
  assert.equal(app.calls.length, 1);
});

test("cup teams get their league games, then their own results", async (t) => {
  const cup = { competition: { code: "CL", type: "CUP" } };
  const future = { ...cup, status: "TIMED", utcDate: "2999-01-01T20:00:00Z", score: { fullTime: { home: null, away: null } } };
  const app = await run(t, [
    ["/competitions/CL/", 200, { matches: [...many(6, 1, 2, cup), ...many(6, 5, 6, cup), match(1, 2, future)] }],
    ["/competitions/PL/", 200, { matches: [...many(12, 1, 9), ...many(12, 7, 8)] }],
    ["/teams/2/", 200, { matches: [...many(9, 2, 9, { competition: { code: "BSA", type: "LEAGUE" } }), ...many(4, 2, 9, { competition: { code: "DFB", type: "CUP" } })] }],
    ["/competitions/", 200, { matches: [] }],
  ], { perMinute: 100 });
  const body = JSON.parse((await app.get("/api/matches?league=CL")).text);
  assert.equal(body.competition.type, "CUP");
  assert.equal(body.pending, false);
  assert.equal(body.notice, null);
  assert.equal(body.history.length, 21); // 12 league + 9 own; other teams and domestic cups left out
  assert.deepEqual(app.calls.filter((c) => c.url.includes("/teams/")).length, 1); // teams 5 and 6 are out
});

test("a competition outside the plan says so and is not asked for again", async (t) => {
  const app = await run(t, [["/competitions/EL/", 403, { message: "Restricted." }]]);
  for (let i = 0; i < 2; i++) {
    const { status, text } = await app.get("/api/matches?league=EL");
    assert.equal(status, 403);
    assert.match(text, /plan does not include/);
  }
  assert.equal(app.calls.length, 1);
});

test("the request limit is respected and the page is told more is coming", async (t) => {
  const app = await run(t, [["/competitions/PL/matches", 200, { matches: many(3, 1, 2) }], ["/competitions/PD/matches", 200, { matches: many(15, 3, 4) }]], { perMinute: 4, grace: 50 });
  const { status, body } = await league(app);
  assert.equal(status, 200);
  assert.equal(body.pending, true);
  assert.equal(app.calls.length, 2); // the team lookups wait
  assert.equal((await app.get("/api/matches?league=PD")).status, 200); // opening a league does not
  assert.equal(app.calls.length, 3);
});

test("private files are not served", async (t) => {
  const app = await run(t, []);
  assert.equal((await app.get("/")).status, 200);
  assert.equal((await app.get("/js/app.js")).status, 200);
  for (const p of ["/.env", "/.env.example", "/server.js", "/lib/store.js", "/data/bet-analyst.db", "/js/..%2fdata/bet-analyst.db", "/js/%2e%2e/.env", "/js/..%2f.env", "/.git/config", "/package.json"]) {
    assert.equal((await app.get(p)).status, 404, p);
  }
});
