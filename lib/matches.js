/*
 * Decides when stored matches are good enough and when to ask football-data.org
 * again, and collects what the page needs for one competition.
 */
const { seasonOf } = require("./store.js");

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
const PAST_SEASONS = 3; // stored as well as the current season

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIN_REFRESH = 10 * MINUTE; // never ask for the same season more often...
const LIVE_REFRESH = MINUTE;     // ...except while a game is being played
const LIVE_WINDOW = 3 * HOUR;    // from kick-off, the longest a game is followed live
const GAME_LENGTH = 105 * MINUTE; // kick-off to final whistle, at the earliest
const RESULT_WAIT = 12 * HOUR;   // after this, a missing result waits for the daily refresh
const TEAM_REFRESH = 12 * HOUR;

const FINAL = new Set(["FINISHED", "AWARDED", "CANCELLED"]);
const isFinished = (m) => m.status === "FINISHED" && m.score.fullTime.home !== null && m.score.fullTime.away !== null;
const teamIds = (matches) => new Set(matches.flatMap((m) => [m.homeTeam.id, m.awayTeam.id]));

function createMatches({ store, get, now = Date.now, grace = 4000 }) {
  const isUpcoming = (m) => ["TIMED", "SCHEDULED"].includes(m.status) && Date.parse(m.utcDate) > now();

  // Refresh once a day for rescheduled games, sooner when a result is due, and
  // every minute during games (only while a page is open to ask for it).
  function currentIsFresh(matches, syncedAt) {
    const age = now() - syncedAt;
    const isLive = matches.some((m) => {
      const sinceKickoff = now() - Date.parse(m.utcDate);
      return ["TIMED", "IN_PLAY", "PAUSED", "SUSPENDED"].includes(m.status) && sinceKickoff >= 0 && sinceKickoff < LIVE_WINDOW;
    });
    if (isLive) return age < LIVE_REFRESH;
    if (age < MIN_REFRESH) return true;
    if (age > DAY) return false;
    return !matches.some((m) => {
      const sinceEnd = now() - (Date.parse(m.utcDate) + GAME_LENGTH);
      return !FINAL.has(m.status) && m.status !== "POSTPONED" && sinceEnd >= 0 && sinceEnd < RESULT_WAIT;
    });
  }

  // Each of these returns { matches, season, syncedAt, problem }. When a refresh
  // fails, the stored copy is returned and problem says why.
  async function currentSeason(code, urgent = false) {
    const stored = () => {
      const season = store.currentSeason(code);
      return { season, matches: store.seasonMatches(code, season), syncedAt: store.syncedAt(`${code}/${season}`), problem: null };
    };
    const before = store.currentSeason(code) ? stored() : null;
    if (before && currentIsFresh(before.matches, before.syncedAt)) return before;
    try {
      const body = await get(`/competitions/${code}/matches`, urgent);
      const season = (body.matches || []).map(seasonOf).find(Boolean);
      if (!season) return before ?? { season: null, matches: [], syncedAt: now(), problem: null };
      store.saveSeason(code, season, body.matches, { time: now(), isCurrent: true });
      return stored();
    } catch (error) {
      if (!before) throw error;
      console.warn(`Using stored ${code} matches: ${error.message}`);
      return { ...before, problem: error.message };
    }
  }

  async function pastSeason(code, season) {
    const resource = `${code}/${season}`;
    const syncedAt = store.syncedAt(resource);
    const matches = syncedAt ? store.seasonMatches(code, season) : [];
    // A season that is over never changes, so it is fetched only once.
    if (syncedAt && (matches.every((m) => FINAL.has(m.status)) || now() - syncedAt < DAY)) {
      return { season, matches, syncedAt, problem: null };
    }
    try {
      const body = await get(`/competitions/${code}/matches?season=${season}`);
      // An empty answer is not stored, or the season would look finished for good.
      if (!body.matches?.length) return { season, matches, syncedAt, problem: null };
      store.saveSeason(code, season, body.matches, { time: now(), isCurrent: false });
    } catch (error) {
      if (!syncedAt) throw error;
      return { season, matches, syncedAt, problem: error.message };
    }
    return { season, matches: store.seasonMatches(code, season), syncedAt: store.syncedAt(resource), problem: null };
  }

  // One team's games from the last year, in every competition.
  async function teamResults(id) {
    const day = (offset) => new Date(now() + offset * DAY).toISOString().slice(0, 10);
    const syncedAt = store.syncedAt(`team/${id}`);
    let problem = null;
    if (!syncedAt || now() - syncedAt > TEAM_REFRESH) {
      try {
        const body = await get(`/teams/${id}/matches?status=FINISHED&dateFrom=${day(-365)}&dateTo=${day(1)}&limit=100`);
        store.saveTeamMatches(id, body.matches || [], { time: now() });
      } catch (error) {
        if (!syncedAt) throw error;
        problem = error.message;
      }
    }
    return { matches: store.teamMatches(id, day(-365)), problem };
  }

  /* ---------- what the page needs for one competition ---------- */
  const jobs = new Map(); // competition code -> history being collected

  // Finds older games for teams with fewer than 15 this season. Runs in the
  // background, because the request limit can stretch it over several minutes.
  function collectHistory(code, matches, season) {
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

    const add = async (load, retry = true) => {
      try {
        const { matches: older, problem } = await load();
        if (problem) job.problem = problem;
        for (const m of older) {
          const relevant = teams.has(m.homeTeam.id) || teams.has(m.awayTeam.id);
          if (relevant && isFinished(m) && !known.has(m.id)) job.history.set(m.id, m);
        }
      } catch (error) {
        if (error.status === 429 && retry) return add(load, false);
        console.warn(`Older results: ${error.message}`);
        job.problem = error.message;
      }
    };

    const run = async () => {
      if (isCup && teams.size) {
        // 1. Most teams in Europe play in one of these leagues.
        await Promise.all(CUP_TEAM_LEAGUES.map((league) => add(() => currentSeason(league))));
      } else if (season && job.shortTeams().length) {
        // 1. Last season of the same league.
        await add(() => pastSeason(code, season - 1));
      }
      // 2. Teams still short: their own results. Domestic cups are left out.
      await Promise.all(job.shortTeams().map((id) => add(async () => {
        const results = await teamResults(id);
        return { ...results, matches: results.matches.filter((m) => m.competitionType !== "CUP" || m.competitionCode === code) };
      })));
    };
    job.finished = run()
      .catch((error) => { console.error(error); job.problem = "Some older results could not be read."; })
      .finally(() => { job.done = true; });
    return job;
  }

  async function loadCompetition(code) {
    const { matches, season, syncedAt, problem } = await currentSeason(code, true);
    let job = jobs.get(code);
    if (!job || job.done) {
      job = collectHistory(code, matches, season);
      jobs.set(code, job);
    }
    // Quick lookups make it into this answer. For slow ones the page asks again.
    let timer;
    await Promise.race([job.finished, new Promise((resolve) => { timer = setTimeout(resolve, grace); })]);
    clearTimeout(timer);

    const short = job.done ? job.shortTeams().length : 0;
    const notices = [
      problem && `Showing stored results, which may be out of date. ${problem}`,
      short && job.problem && `Older results are missing for ${short} ${short === 1 ? "team" : "teams"}. ${job.problem}`,
    ].filter(Boolean);
    return {
      competition: { code, ...COMPETITIONS[code] },
      updatedAt: new Date(syncedAt).toISOString(),
      pending: !job.done,
      notice: notices.join(" ") || null,
      matches,
      history: [...job.history.values()],
    };
  }

  // The current season and the ones before it, oldest first. Only seasons that
  // are not stored yet cost a request.
  async function loadSeasons(code) {
    const current = await currentSeason(code);
    if (!current.season) return [current];
    const years = Array.from({ length: PAST_SEASONS }, (_, i) => current.season - PAST_SEASONS + i);
    const past = await Promise.all(years.map((year) => pastSeason(code, year)));
    return [...past, current];
  }

  return { loadCompetition, loadSeasons };
}

module.exports = { createMatches, isFinished, COMPETITIONS };
