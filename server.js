/*
 * Local server: serves the page and its matches. Matches come from the database
 * in data/, which is filled from football-data.org when something is missing.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const { createClient, ApiError } = require("./lib/api.js");
const { createMatches, COMPETITIONS } = require("./lib/matches.js");
const { createCrests } = require("./lib/crests.js");
const { openStore, DATA_FOLDER, DATABASE_FILE } = require("./lib/store.js");

// The leagues the page loads. The first one is shown when it opens.
// "EL" (Europa League) can be added with a football-data.org plan that includes it.
const ENABLED = ["PPL", "PD", "PL", "SA", "CL"];

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
// Only these files are ever served, so .env and server.js stay private.
const PUBLIC = /^\/(index\.html|css\/[\w-]+\.css|js\/[\w-]+\.js)$/;

function createServer({ matches, crests = async () => null, enabled = ENABLED }) {
  const send = (res, status, type, body) => {
    res.writeHead(status, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(body);
  };
  const sendJson = (res, status, value) => send(res, status, "application/json", JSON.stringify(value));

  async function handleMatches(res, code) {
    try {
      if (!enabled.includes(code)) throw new ApiError(400, "Unknown league.");
      sendJson(res, 200, await matches.loadCompetition(code));
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
      sendJson(res, error.status || 500, { error: error instanceof ApiError ? error.message : "The server had a problem. Check its terminal window." });
    }
  }

  async function handleCrest(res, id) {
    const image = await crests(id).catch((error) => console.error(error)); // the page can do without it
    if (!image) return send(res, 404, "text/plain", "Not found");
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=86400", "X-Content-Type-Options": "nosniff" });
    res.end(image);
  }

  return http.createServer((req, res) => {
    if (req.method !== "GET") return send(res, 405, "text/plain", "Method not allowed");
    const [pathname, query = ""] = req.url.split("?");
    if (pathname === "/api/matches") return handleMatches(res, new URLSearchParams(query).get("league"));
    if (pathname === "/api/leagues") {
      return sendJson(res, 200, enabled.map((code) => ({ code, name: COMPETITIONS[code].name, country: COMPETITIONS[code].country })));
    }
    const crest = /^\/crests\/(\d{1,9}|[A-Z]{2,3})\.png$/.exec(pathname);
    if (crest) return handleCrest(res, Number(crest[1]) || crest[1]);
    const file = pathname === "/" ? "/index.html" : pathname;
    if (!PUBLIC.test(file)) return send(res, 404, "text/plain", "Not found");
    fs.readFile(path.join(__dirname, file), (error, body) =>
      error ? send(res, 404, "text/plain", "Not found") : send(res, 200, TYPES[path.extname(file)], body));
  });
}

if (require.main === module) {
  const envFile = path.join(__dirname, ".env");
  if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const apiKey = process.env.FOOTBALL_DATA_API_KEY || "";
  const port = Number(process.env.PORT) || 3000;
  const perMinute = Number(process.env.FOOTBALL_DATA_REQUESTS_PER_MINUTE) || 10;
  const store = openStore(DATABASE_FILE);
  const crests = createCrests({ folder: path.join(DATA_FOLDER, "crests"), isKnown: store.hasTeam });
  const matches = createMatches({ store, get: createClient({ apiKey, perMinute }) });
  createServer({ matches, crests })
    .on("error", (error) => {
      console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Set another PORT in .env.` : error);
      process.exit(1);
    })
    .listen(port, "127.0.0.1", async () => {
      console.log(`Bet Analyst is running at http://localhost:${port}`);
      if (!apiKey.trim()) {
        console.log(`No API key found in .env. Dummy data: http://localhost:${port}/?demo`);
        return;
      }
      // Fill the database with past seasons. Costs nothing once they are stored.
      for (const code of ENABLED.filter((c) => COMPETITIONS[c].type === "LEAGUE")) {
        for (let tries = 3; tries; tries--) {
          try {
            const seasons = await matches.loadSeasons(code);
            console.log(`${COMPETITIONS[code].name}: ${seasons.length} seasons in the database.`);
            break;
          } catch (error) {
            // After "too many requests" the client waits by itself, so try again.
            if (error.status === 429 && tries > 1) continue;
            console.warn(`${COMPETITIONS[code].name}: past seasons are not stored yet. ${error.message}`);
            break;
          }
        }
      }
    });
}

module.exports = { createServer };
