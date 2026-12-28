/*
 * Local server: serves the page and fetches matches from football-data.org.
 * The API key is read from .env and only ever sent to football-data.org.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const API = "https://api.football-data.org/v4";
// The leagues the page loads. The first one is shown when it opens.
// Add codes from COMPETITIONS to bring others back, for example ["PPL", "PD", "PL", "SA", "CL"].
const ENABLED = ["PPL"];

const COMPETITIONS = {
  PPL: { name: "Primeira Liga", country: "Portugal", type: "LEAGUE" },
  PD: { name: "La Liga", country: "Spain", type: "LEAGUE" },
  PL: { name: "Premier League", country: "England", type: "LEAGUE" },
  SA: { name: "Serie A", country: "Italy", type: "LEAGUE" },
  CL: { name: "Champions League", type: "CUP" },
  EL: { name: "Europa League", type: "CUP" }, // not in football-data.org's free plan
};
// Leagues searched for the recent games of teams in European cups.
const CUP_TEAM_LEAGUES = ["PPL", "PD", "PL", "SA", "BL1", "FL1", "DED"];
const SAMPLE_SIZE = 15;
const MINUTE = 60 * 1000;
const FRESH = 10 * MINUTE;        // the competition being shown
const RECENT = 60 * MINUTE;       // other leagues, and refusals
const HISTORY = 12 * 60 * MINUTE; // past results hardly change

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/* ---------- football-data.org client ---------- */
function createClient({ apiKey, fetch, perMinute }) {
  const cache = new Map(); // path -> { time, data, refusal, pending }

  // Requests wait in line so the plan's limit per minute is never passed.
  // Urgent ones (a competition being opened) go before background history, which
  // also leaves a few requests a minute unused so that opening one never waits on it.
  const backgroundLimit = Math.max(1, perMinute - 2);
  const queue = [];
  let started = [];
  let blockedUntil = 0;
  let timer = null;
  function pump() {
    clearTimeout(timer);
    while (queue.length) {
      const now = Date.now();
      started = started.filter((time) => now - time < MINUTE);
      const urgent = queue.findIndex((job) => job.urgent);
      const limit = urgent >= 0 ? perMinute : backgroundLimit;
      const freeAt = started.length >= limit ? started[started.length - limit] + MINUTE : 0;
      const wait = Math.max(blockedUntil, freeAt) - now;
      if (wait > 0) {
        timer = setTimeout(pump, wait + 50);
        timer.unref();
        return;
      }
      const [job] = queue.splice(Math.max(urgent, 0), 1);
      started.push(now);
      request(job.apiPath).then(job.resolve, job.reject);
    }
  }
  const enqueue = (apiPath, urgent) =>
    new Promise((resolve, reject) => {
      queue.push({ apiPath, urgent, resolve, reject });
      pump();
    });

  async function request(apiPath) {
    let response;
    try {
      response = await fetch(API + apiPath, {
        headers: { "X-Auth-Token": apiKey },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new ApiError(502, "Could not reach football-data.org. Check your internet connection.");
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body) return body;
    if (response.status === 429) {
      const seconds = Number(response.headers.get("X-RequestCounter-Reset")) || 60;
      blockedUntil = Date.now() + seconds * 1000;
      throw new ApiError(429, `football-data.org's request limit is reached. Try again in ${seconds} seconds.`);
    }
    if (response.status === 403) {
      throw new ApiError(403, "Your football-data.org plan does not include this data.");
    }
    if ([400, 401].includes(response.status)) {
      const reason = body?.message || body?.error || `status ${response.status}`;
      throw new ApiError(502, `football-data.org refused the request (${String(reason).replace(/\.$/, "")}). Check the key in .env.`);
    }
    throw new ApiError(502, `football-data.org had a problem (status ${response.status}). Try again later.`);
  }

  // Returns { data, time }. Simultaneous calls share one request, and an old copy
  // is better than an error.
  return async function get(apiPath, maxAge, urgent = false) {
    const entry = cache.get(apiPath) || {};
    if (entry.data && Date.now() - entry.time < maxAge) return entry;
    if (entry.refusal && Date.now() - entry.refusal.time < RECENT) throw entry.refusal.error;
    if (entry.pending) {
      const waiting = queue.find((job) => job.apiPath === apiPath);
      if (waiting && urgent) {
        waiting.urgent = true;
        pump();
      }
    } else {
      cache.set(apiPath, entry);
      entry.pending = enqueue(apiPath, urgent)
        .then(
          (data) => Object.assign(entry, { data, time: Date.now(), refusal: null }),
          (error) => {
            // Asking again will not help, so do not spend requests on it.
            if (error.status === 403) entry.refusal = { error, time: Date.now() };
            throw error;
          }
        )
        .finally(() => { entry.pending = null; });
    }
    try {
      await entry.pending;
    } catch (error) {
      if (!entry.data) throw error;
      console.warn(`Using an older copy: ${error.message}`);
    }
    return entry;
  };
}

/* ---------- matches for one competition ---------- */
const slimTeam = (t) => {
  const name = t.shortName || t.name;
  return { id: t.id, name, tla: t.tla?.trim() || name.slice(0, 3).toUpperCase() };
};

function slimMatch(m) {
  // fullTime can include extra time and penalties (play-offs); regularTime is the 90 minutes.
  const score = m.score?.regularTime ?? m.score?.fullTime;
  return {
    id: m.id,
    utcDate: m.utcDate,
    status: m.status,
    matchday: m.matchday,
    stage: m.stage,
    competitionCode: m.competition?.code,
    homeTeam: slimTeam(m.homeTeam),
    awayTeam: slimTeam(m.awayTeam),
    score: { fullTime: { home: score?.home ?? null, away: score?.away ?? null } },
  };
}

const slimMatches = (body) =>
  (body.matches || []).filter((m) => m.homeTeam?.id && m.awayTeam?.id).map(slimMatch);

const isFinished = (m) => m.status === "FINISHED" && m.score.fullTime.home !== null && m.score.fullTime.away !== null;

const isUpcoming = (m) => ["TIMED", "SCHEDULED"].includes(m.status) && new Date(m.utcDate) > new Date();
const teamIds = (matches) => new Set(matches.flatMap((m) => [m.homeTeam.id, m.awayTeam.id]));

function createLoader({ get, grace }) {
  const jobs = new Map(); // competition code -> history being collected

  // Finds older games for teams with fewer than 15 this season. Runs in the
  // background, because the request limit can stretch it over several minutes.
  function collectHistory(code, matches, seasonYear) {
    const isCup = COMPETITIONS[code].type === "CUP";
    const teams = teamIds(isCup ? matches.filter(isUpcoming) : matches);
    const known = new Set(matches.map((m) => m.id));
    const job = { history: new Map(), problem: null, done: false };

    job.shortTeams = () => {
      const counts = new Map([...teams].map((id) => [id, 0]));
      for (const m of [...matches, ...job.history.values()].filter(isFinished)) {
        for (const id of [m.homeTeam.id, m.awayTeam.id]) if (counts.has(id)) counts.set(id, counts.get(id) + 1);
      }
      return [...counts].filter(([, n]) => n < SAMPLE_SIZE).map(([id]) => id);
    };

    const add = async (apiPath, maxAge, keep = () => true, retry = true) => {
      try {
        const { data } = await get(apiPath, maxAge);
        for (const m of slimMatches({ matches: (data.matches || []).filter(keep) })) {
          const relevant = teams.has(m.homeTeam.id) || teams.has(m.awayTeam.id);
          if (relevant && isFinished(m) && !known.has(m.id)) job.history.set(m.id, m);
        }
      } catch (error) {
        if (error.status === 429 && retry) return add(apiPath, maxAge, keep, false);
        console.warn(`${apiPath}: ${error.message}`);
        job.problem = error.message;
      }
    };

    const run = async () => {
      if (isCup && teams.size) {
        // 1. Most teams in Europe play in one of these leagues.
        await Promise.all(CUP_TEAM_LEAGUES.map((league) => add(`/competitions/${league}/matches`, RECENT)));
      } else if (seasonYear && job.shortTeams().length) {
        // 1. Last season of the same league.
        await add(`/competitions/${code}/matches?season=${seasonYear - 1}`, HISTORY);
      }
      // 2. Teams still short: their own results. Domestic cups are left out.
      const day = (offset) => new Date(Date.now() + offset * 24 * 60 * MINUTE).toISOString().slice(0, 10);
      await Promise.all(job.shortTeams().map((id) =>
        add(
          `/teams/${id}/matches?status=FINISHED&dateFrom=${day(-365)}&dateTo=${day(1)}&limit=100`,
          HISTORY,
          (m) => m.competition?.type !== "CUP" || m.competition.code === code
        )));
    };
    job.finished = run()
      .catch((error) => { console.error(error); job.problem = "Some older results could not be read."; })
      .finally(() => { job.done = true; });
    return job;
  }

  return async function loadCompetition(code) {
    const { data, time } = await get(`/competitions/${code}/matches`, FRESH, true);
    const matches = slimMatches(data);
    let job = jobs.get(code);
    if (!job || job.done) {
      const seasonYear = Number(data.matches?.[0]?.season?.startDate?.slice(0, 4));
      job = collectHistory(code, matches, seasonYear);
      jobs.set(code, job);
    }
    // Quick lookups make it into this answer. For slow ones the page asks again.
    let timer;
    await Promise.race([job.finished, new Promise((resolve) => { timer = setTimeout(resolve, grace); })]);
    clearTimeout(timer);

    const short = job.done ? job.shortTeams().length : 0;
    return {
      competition: { code, ...COMPETITIONS[code] },
      updatedAt: new Date(time).toISOString(),
      pending: !job.done,
      notice: short && job.problem ? `Older results are missing for ${short} ${short === 1 ? "team" : "teams"}. ${job.problem}` : null,
      matches,
      history: [...job.history.values()],
    };
  };
}

/* ---------- HTTP ---------- */
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
// Only these files are ever served, so .env and server.js stay private.
const PUBLIC = /^\/(index\.html|css\/[\w-]+\.css|js\/[\w-]+\.js)$/;

function createServer({ apiKey = "", fetch = globalThis.fetch, perMinute = 10, grace = 4000, enabled = ENABLED } = {}) {
  const key = apiKey.trim();
  const loadCompetition = createLoader({ get: createClient({ apiKey: key, fetch, perMinute }), grace });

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
      if (!key) throw new ApiError(503, "No API key yet. Copy .env.example to .env, paste your football-data.org key into it and restart the server.");
      if (!/^[\w-]+$/.test(key)) throw new ApiError(503, "The API key in .env has unexpected characters. Paste it again and restart the server.");
      sendJson(res, 200, await loadCompetition(code));
    } catch (error) {
      if (!(error instanceof ApiError)) console.error(error);
      sendJson(res, error.status || 500, { error: error instanceof ApiError ? error.message : "The server had a problem. Check its terminal window." });
    }
  }

  return http.createServer((req, res) => {
    if (req.method !== "GET") return send(res, 405, "text/plain", "Method not allowed");
    const [pathname, query = ""] = req.url.split("?");
    if (pathname === "/api/matches") return handleMatches(res, new URLSearchParams(query).get("league"));
    if (pathname === "/api/leagues") {
      return sendJson(res, 200, enabled.map((code) => ({ code, name: COMPETITIONS[code].name, country: COMPETITIONS[code].country })));
    }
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
  createServer({ apiKey, perMinute })
    .on("error", (error) => {
      console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Set another PORT in .env.` : error);
      process.exit(1);
    })
    .listen(port, "127.0.0.1", () => {
      console.log(`Bet Analyst is running at http://localhost:${port}`);
      if (!apiKey.trim()) console.log(`No API key found in .env. Dummy data: http://localhost:${port}/?demo`);
    });
}

module.exports = { createServer };
