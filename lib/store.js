/*
 * The database: one SQLite file holding every match loaded from football-data.org.
 * All SQL is in this file, so another SQLite package could replace node:sqlite here.
 */
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA_VERSION = 1;
const SCHEMA = `
  CREATE TABLE competitions (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT,               -- LEAGUE or CUP
    current_season INTEGER   -- year the season starts in
  );
  CREATE TABLE teams (
    id INTEGER PRIMARY KEY,  -- football-data.org ids, here and in matches
    name TEXT NOT NULL,
    short_name TEXT,
    tla TEXT
  );
  CREATE TABLE matches (
    id INTEGER PRIMARY KEY,
    competition_code TEXT NOT NULL REFERENCES competitions(code),
    season INTEGER NOT NULL,
    matchday INTEGER,
    stage TEXT,
    utc_date TEXT NOT NULL,
    status TEXT NOT NULL,
    home_team_id INTEGER NOT NULL REFERENCES teams(id),
    away_team_id INTEGER NOT NULL REFERENCES teams(id),
    half_time_home INTEGER,
    half_time_away INTEGER,
    full_time_home INTEGER,  -- includes extra time and penalties
    full_time_away INTEGER,
    regular_time_home INTEGER, -- after 90 minutes; only set when the game went on longer
    regular_time_away INTEGER,
    last_updated TEXT
  );
  CREATE INDEX matches_season ON matches (competition_code, season);
  CREATE INDEX matches_home ON matches (home_team_id);
  CREATE INDEX matches_away ON matches (away_team_id);
  CREATE TABLE syncs (       -- when something was last fetched, such as 'PPL/2026' or 'team/503'
    resource TEXT PRIMARY KEY,
    synced_at INTEGER NOT NULL -- milliseconds since 1970
  );
`;

const SELECT_MATCHES = `
  SELECT m.*, c.type AS competition_type,
    coalesce(h.short_name, h.name) AS home_name, h.tla AS home_tla,
    coalesce(a.short_name, a.name) AS away_name, a.tla AS away_tla
  FROM matches m
  JOIN competitions c ON c.code = m.competition_code
  JOIN teams h ON h.id = m.home_team_id
  JOIN teams a ON a.id = m.away_team_id`;

const seasonOf = (match) => Number(match.season?.startDate?.slice(0, 4)) || null;

// The shape the page and the model use. The score is after 90 minutes.
function toMatch(row) {
  const team = (id, name, tla) => ({ id, name, tla: tla?.trim() || name.slice(0, 3).toUpperCase() });
  return {
    id: row.id,
    utcDate: row.utc_date,
    status: row.status,
    matchday: row.matchday,
    stage: row.stage,
    competitionCode: row.competition_code,
    competitionType: row.competition_type,
    homeTeam: team(row.home_team_id, row.home_name, row.home_tla),
    awayTeam: team(row.away_team_id, row.away_name, row.away_tla),
    score: {
      fullTime: {
        home: row.regular_time_home ?? row.full_time_home,
        away: row.regular_time_away ?? row.full_time_away,
      },
    },
  };
}

function openStore(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // DELETE keeps everything in the one file, so a backup is a plain copy of it.
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = DELETE; PRAGMA foreign_keys = ON;");

  // Everything inside happens, or none of it does.
  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  transaction(() => {
    const { user_version: version } = db.prepare("PRAGMA user_version").get();
    if (version > SCHEMA_VERSION) throw new Error(`${file} was made by a newer version of this project.`);
    if (version === 0) db.exec(`${SCHEMA} PRAGMA user_version = ${SCHEMA_VERSION};`);
  });

  const sql = {
    competition: db.prepare(`
      INSERT INTO competitions (code, name, type) VALUES (?, ?, ?)
      ON CONFLICT (code) DO UPDATE SET name = excluded.name, type = coalesce(excluded.type, type)`),
    team: db.prepare(`
      INSERT INTO teams (id, name, short_name, tla) VALUES (?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name,
        short_name = coalesce(excluded.short_name, short_name), tla = coalesce(excluded.tla, tla)`),
    // The feed can send an old copy, which must not undo a newer result.
    match: db.prepare(`
      INSERT INTO matches (id, competition_code, season, matchday, stage, utc_date, status, home_team_id, away_team_id,
        half_time_home, half_time_away, full_time_home, full_time_away, regular_time_home, regular_time_away, last_updated)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET competition_code = excluded.competition_code, season = excluded.season,
        matchday = excluded.matchday, stage = excluded.stage, utc_date = excluded.utc_date, status = excluded.status,
        home_team_id = excluded.home_team_id, away_team_id = excluded.away_team_id,
        half_time_home = excluded.half_time_home, half_time_away = excluded.half_time_away,
        full_time_home = excluded.full_time_home, full_time_away = excluded.full_time_away,
        regular_time_home = excluded.regular_time_home, regular_time_away = excluded.regular_time_away,
        last_updated = excluded.last_updated
      WHERE excluded.last_updated >= matches.last_updated
        OR excluded.last_updated IS NULL OR matches.last_updated IS NULL`),
    seasonIds: db.prepare("SELECT id FROM matches WHERE competition_code = ? AND season = ?"),
    deleteMatch: db.prepare("DELETE FROM matches WHERE id = ?"),
    hasTeam: db.prepare("SELECT 1 FROM teams WHERE id = ?"),
    setCurrent: db.prepare("UPDATE competitions SET current_season = ? WHERE code = ?"),
    getCurrent: db.prepare("SELECT current_season FROM competitions WHERE code = ?"),
    setSync: db.prepare("INSERT INTO syncs VALUES (?, ?) ON CONFLICT (resource) DO UPDATE SET synced_at = excluded.synced_at"),
    getSync: db.prepare("SELECT synced_at FROM syncs WHERE resource = ?"),
    seasonMatches: db.prepare(`${SELECT_MATCHES} WHERE m.competition_code = ? AND m.season = ? ORDER BY m.utc_date, m.id`),
    teamMatches: db.prepare(`${SELECT_MATCHES} WHERE (m.home_team_id = ? OR m.away_team_id = ?) AND m.utc_date >= ? ORDER BY m.utc_date, m.id`),
  };

  // Saves matches as football-data.org sends them. Games whose teams are not
  // decided yet are skipped. Returns the ids that were saved.
  function saveMatches(matches, { code, season } = {}) {
    const saved = new Set();
    for (const m of matches) {
      const matchSeason = season ?? seasonOf(m);
      const matchCode = code ?? m.competition?.code;
      if (!m.homeTeam?.id || !m.awayTeam?.id || !matchCode || !matchSeason) continue;
      sql.competition.run(matchCode, m.competition?.name ?? matchCode, m.competition?.type ?? null);
      for (const t of [m.homeTeam, m.awayTeam]) sql.team.run(t.id, t.name ?? t.shortName ?? `Team ${t.id}`, t.shortName ?? null, t.tla ?? null);
      const goals = (part) => [m.score?.[part]?.home ?? null, m.score?.[part]?.away ?? null];
      sql.match.run(m.id, matchCode, matchSeason, m.matchday ?? null, m.stage ?? null, m.utcDate, m.status,
        m.homeTeam.id, m.awayTeam.id, ...goals("halfTime"), ...goals("fullTime"), ...goals("regularTime"), m.lastUpdated ?? null);
      saved.add(m.id);
    }
    return saved;
  }

  return {
    // Replaces a season with a complete new copy of it.
    saveSeason(code, season, matches, { time, isCurrent }) {
      transaction(() => {
        const saved = saveMatches(matches, { code, season });
        if (saved.size) {
          for (const { id } of sql.seasonIds.all(code, season)) if (!saved.has(id)) sql.deleteMatch.run(id);
        }
        if (isCurrent) sql.setCurrent.run(season, code);
        sql.setSync.run(`${code}/${season}`, time);
      });
    },
    saveTeamMatches(teamId, matches, { time }) {
      transaction(() => {
        saveMatches(matches);
        sql.setSync.run(`team/${teamId}`, time);
      });
    },
    currentSeason: (code) => sql.getCurrent.get(code)?.current_season ?? null,
    syncedAt: (resource) => sql.getSync.get(resource)?.synced_at ?? null,
    seasonMatches: (code, season) => sql.seasonMatches.all(code, season).map(toMatch),
    teamMatches: (teamId, since) => sql.teamMatches.all(teamId, teamId, since).map(toMatch),
    hasTeam: (id) => sql.hasTeam.get(id) !== undefined,
    close: () => db.close(),
  };
}

const DATA_FOLDER = path.join(__dirname, "..", "data");
const DATABASE_FILE = path.join(DATA_FOLDER, "bet-analyst.db");

module.exports = { openStore, seasonOf, DATA_FOLDER, DATABASE_FILE };
