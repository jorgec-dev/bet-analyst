const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createCrests } = require("../lib/crests.js");
const { createServer } = require("../server.js");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const DAY = 24 * 60 * 60 * 1000;

function setup(t, answer = () => new Response(PNG)) {
  const folder = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bet-crests-")), "crests");
  t.after(() => fs.rmSync(path.dirname(folder), { recursive: true, force: true }));
  const calls = [];
  const clock = { time: Date.now() };
  const app = { answer };
  const fetch = async (url) => { calls.push(url); return app.answer(); };
  const create = () => createCrests({ folder, fetch, now: () => clock.time, isKnown: (id) => id === 503 });
  return Object.assign(app, { folder, calls, clock, create, get: create() });
}

test("an icon is downloaded once and kept after a restart", async (t) => {
  const app = setup(t);
  const [a, b] = await Promise.all([app.get(503), app.get(503)]);
  assert.deepEqual([a, b], [PNG, PNG]);
  assert.deepEqual(await app.create()(503), PNG);
  assert.deepEqual(app.calls, ["https://crests.football-data.org/503.png"]);
  assert.deepEqual(fs.readdirSync(app.folder), ["503.png"]);
});

test("unknown teams are never downloaded", async (t) => {
  const app = setup(t);
  assert.equal(await app.get(999), null);
  assert.equal(app.calls.length, 0);
});

test("league icons use the current logo and are kept under the league's code", async (t) => {
  const app = setup(t);
  assert.deepEqual(await app.get("PD"), PNG);
  assert.equal(await app.get("XX"), null);
  assert.deepEqual(app.calls, ["https://crests.football-data.org/laliga.png"]);
  assert.deepEqual(fs.readdirSync(app.folder), ["PD.png"]);
});

test("a failed or wrong download is not saved, and is tried again later", async (t) => {
  t.mock.method(console, "warn", () => {});
  const app = setup(t, () => new Response("<html>not an image</html>"));
  assert.equal(await app.get(503), null);
  assert.equal(await app.get(503), null);
  assert.equal(app.calls.length, 1);
  assert.equal(fs.existsSync(app.folder), false);
  app.clock.time += DAY;
  app.answer = () => new Response(PNG);
  assert.deepEqual(await app.get(503), PNG);
});

test("an old icon is still used when it cannot be renewed", async (t) => {
  t.mock.method(console, "warn", () => {});
  const app = setup(t);
  await app.get(503);
  app.clock.time += 301 * DAY;
  app.answer = () => { throw new Error("offline"); };
  assert.deepEqual(await app.get(503), PNG);
  assert.equal(app.calls.length, 2);
});

test("the server sends icons by team number or league code only", async (t) => {
  const app = setup(t);
  const server = createServer({ matches: {}, crests: app.get });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const get = (p) => fetch(`http://127.0.0.1:${server.address().port}${p}`);
  const icon = await get("/crests/503.png");
  assert.equal(icon.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await icon.arrayBuffer()), PNG);
  assert.equal((await get("/crests/PPL.png")).status, 200);
  for (const p of ["/crests/999.png", "/crests/XX.png", "/crests/laliga.png", "/crests/..%2f503.png", "/crests/503.svg", "/crests/"]) assert.equal((await get(p)).status, 404);
});
