/*
 * Checks the model against finished games: npm run backtest
 * Add a league code for another league: npm run backtest -- PL
 * Bets that combine all four country leagues: npm run backtest -- COMBINED
 *
 * Replays each game with only the results known before its kick-off, using the
 * same js/model.js as the page, and scores the odds against what happened.
 * Results come from the database; anything missing is fetched and stored first.
 */
const path = require("node:path");

global.window = global; // the model is written for the browser
require("../js/model.js");
require("../js/bets.js");
require("../js/standings.js");
const { analyse } = global.BetAnalyst.model;
const { betSets, matchdayGames, combinedSets, roundGames, ROUND_LENGTH } = global.BetAnalyst.bets;
const { leagueTable } = global.BetAnalyst.standings;

const { createClient } = require("../lib/api.js");
const { createMatches, isFinished, COMPETITIONS } = require("../lib/matches.js");
const { openStore, DATABASE_FILE } = require("../lib/store.js");

const LEAGUE = (process.argv[2] || "PPL").toUpperCase();
const MATCH_LENGTH = 2.5 * 60 * 60 * 1000; // a game is known this long after kick-off
const OUTCOMES = ["home", "draw", "away"];

// What the page would have shown for these games at the given time.
function fixturesBefore(games, time, season, previousSeason, code = LEAGUE) {
  const known = (m) => Date.parse(m.utcDate) + MATCH_LENGTH < time;
  const matches = season.filter(known);
  const played = (id) => matches.filter((m) => m.homeTeam.id === id || m.awayTeam.id === id).length;
  const teams = new Set(season.flatMap((m) => [m.homeTeam.id, m.awayTeam.id]));
  // Like server.js: last season is added while any team has fewer than 15 games.
  const history = [...teams].some((id) => played(id) < 15)
    ? previousSeason.filter((m) => teams.has(m.homeTeam.id) || teams.has(m.awayTeam.id))
    : [];
  // The results are removed, so the model cannot see them.
  const upcoming = games.map((game) =>
    ({ ...game, status: "TIMED", utcDate: "2999-01-01T00:00:00Z", score: { fullTime: { home: null, away: null } } }));
  const { fixtures } = analyse({ competition: { code, type: "LEAGUE" }, matches: [...matches, ...upcoming], history });
  return { fixtures, matches };
}

const gridChance = (grid, test) => grid.flatMap((row, h) => row.filter((_, a) => test(h, a))).reduce((x, y) => x + y, 0);

// The prediction for one game and what happened, or null for no odds.
function predictBefore(game, season, previousSeason) {
  const { fixtures: [fixture], matches } = fixturesBefore([game], Date.parse(game.utcDate), season, previousSeason);
  if (!fixture.prediction) return null;

  // Benchmark: how often each result happens in the league, ignoring the teams.
  const past = [...previousSeason, ...matches];
  const rate = (test) => past.filter((m) => test(m.score.fullTime.home, m.score.fullTime.away)).length / past.length;
  const market = (name) => fixture.prediction.markets.find((m) => m.name === name).chance;
  const { home: h, away: a } = game.score.fullTime;
  return {
    game,
    model: OUTCOMES.map((o) => fixture.prediction[o]),
    average: [rate((x, y) => x > y), rate((x, y) => x === y), rate((x, y) => x < y)],
    actual: h > a ? 0 : h === a ? 1 : 2,
    formPick: fixture.home.points >= fixture.away.points ? 0 : 2,
    expectedGoals: fixture.prediction.expected.home + fixture.prediction.expected.away,
    goals: h + a,
    teamGoals: [1, 2, 3].map((line) => [
      { model: gridChance(fixture.prediction.grid, (x) => x >= line), average: rate((x) => x >= line), actual: h >= line },
      { model: gridChance(fixture.prediction.grid, (x, y) => y >= line), average: rate((x, y) => y >= line), actual: a >= line },
    ]),
    over: { model: market("Over 2.5 goals"), average: rate((x, y) => x + y > 2.5), actual: h + a > 2.5 },
    both: { model: market("Both teams score"), average: rate((x, y) => x > 0 && y > 0), actual: h > 0 && a > 0 },
  };
}

// The four bet sets as they stood before each finished matchday, and whether they won.
function replayBets(allMatches, season, previousSeason) {
  const matchdays = [...new Set(allMatches.map((m) => m.matchday))].filter(Boolean);
  return matchdays.flatMap((matchday) => {
    const games = matchdayGames(allMatches, matchday);
    if (!games.every(isFinished)) return [];
    const start = Math.min(...games.map((m) => Date.parse(m.utcDate)));
    const { fixtures } = fixturesBefore(games, start, season, previousSeason);
    return settle(betSets(fixtures, matchday).sets, games);
  });
}

// Adds whether each set won, from the real scores.
function settle(sets, games) {
  const won = ({ match, wins }) => {
    const { home, away } = games.find((m) => m.id === match.id).score.fullTime;
    return wins(home, away);
  };
  return sets.filter((s) => s.bets.length).map((s) => ({ ...s, won: s.bets.every(won), legsWon: s.bets.filter(won).length }));
}

// The combined sets, week by week. leagues: [{ code, season, previousSeason }] with finished games.
function replayCombined(leagues) {
  let left = leagues.flatMap((l) => l.season.map((match) => ({ league: l, match })))
    .sort((a, b) => Date.parse(a.match.utcDate) - Date.parse(b.match.utcDate));
  const sets = [];
  while (left.length) {
    const start = Date.parse(left[0].match.utcDate);
    const round = roundGames(left);
    const fixtures = [];
    const topTeams = [];
    for (const { code, season, previousSeason } of leagues) {
      const games = round.filter((r) => r.league.code === code).map((r) => r.match);
      if (!games.length) continue;
      const before = fixturesBefore(games, start, season, previousSeason, code);
      const dates = new Map(games.map((m) => [m.id, m.utcDate]));
      fixtures.push(...before.fixtures.map((f) => ({ ...f, match: { ...f.match, utcDate: dates.get(f.match.id) } })));
      topTeams.push(...leagueTable(before.matches).slice(0, 3).map((r) => r.team.id));
    }
    sets.push(...settle(combinedSets(fixtures, topTeams).sets, round.map((r) => r.match)));
    left = left.filter(({ match }) => Date.parse(match.utcDate) >= start + ROUND_LENGTH);
  }
  return sets;
}

/* ---------- scoring ---------- */
const mean = (list, pick) => list.reduce((total, item) => total + pick(item), 0) / list.length;
// Log loss: the surprise at the real result. Lower is better.
const logLoss = (r, who) => -Math.log(Math.max(r[who][r.actual], 1e-9));
// Ranked probability score: like log loss, but a draw is "closer" to a win. Lower is better.
const rps = (r, who) => {
  const [h, d] = r[who];
  return ((h - (r.actual === 0)) ** 2 + (h + d - (r.actual <= 1)) ** 2) / 2;
};
const yesNoLoss = (x, who) => -Math.log(Math.max(x.actual ? x[who] : 1 - x[who], 1e-9));
const pick = (chances) => chances.indexOf(Math.max(...chances));

// 95% range for the mean of a per-game difference (bootstrap, fixed seed).
function range(values) {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const means = Array.from({ length: 4000 }, () => {
    let total = 0;
    for (let i = 0; i < values.length; i++) total += values[Math.floor(random() * values.length)];
    return total / values.length;
  }).sort((a, b) => a - b);
  return [means[100], means[3899]];
}

const percent = (x) => `${(x * 100).toFixed(1)}%`;
const signedRange = ([low, high]) => `${low.toFixed(4)} to ${high.toFixed(4)}`;

function report(title, rows) {
  const hit = (guess) => percent(mean(rows, (r) => guess(r) === r.actual));
  console.log(`\n${title}: ${rows.length} games`);
  console.log(`  Right result picked   model ${hit((r) => pick(r.model))}, always home ${hit(() => 0)}, better form ${hit((r) => r.formPick)}`);
  console.log(`  Log loss              model ${mean(rows, (r) => logLoss(r, "model")).toFixed(4)}, league average ${mean(rows, (r) => logLoss(r, "average")).toFixed(4)}`);
  console.log(`    model minus average ${signedRange(range(rows.map((r) => logLoss(r, "model") - logLoss(r, "average"))))} (95% range, below 0 = model better)`);
  console.log(`  Ranked prob. score    model ${mean(rows, (r) => rps(r, "model")).toFixed(4)}, league average ${mean(rows, (r) => rps(r, "average")).toFixed(4)}`);
}

function reportDetails(rows) {
  console.log("\nOutcomes: how often the model expects each, and how often it happened");
  OUTCOMES.forEach((name, i) =>
    console.log(`  ${name.padEnd(5)} expected ${percent(mean(rows, (r) => r.model[i]))}, happened ${percent(mean(rows, (r) => r.actual === i))}`));

  console.log("\nWhen the model says X%, how often does it happen? (home, draw and away chances together)");
  const chances = rows.flatMap((r) => r.model.map((p, i) => ({ p, hit: r.actual === i })));
  for (const [low, high] of [[0, .1], [.1, .2], [.2, .3], [.3, .4], [.4, .5], [.5, .6], [.6, .7], [.7, .8], [.8, 1.01]]) {
    const group = chances.filter((c) => c.p >= low && c.p < high);
    if (group.length) {
      console.log(`  ${`${Math.round(low * 100)}-${Math.min(100, Math.round(high * 100))}%`.padEnd(8)} said ${percent(mean(group, (c) => c.p))}, happened ${percent(mean(group, (c) => c.hit))} (${group.length} chances)`);
    }
  }

  console.log("\nGoals");
  console.log(`  Per game: expected ${mean(rows, (r) => r.expectedGoals).toFixed(2)}, scored ${mean(rows, (r) => r.goals).toFixed(2)}`);
  for (const [key, name] of [["over", "Over 2.5"], ["both", "Both score"]]) {
    const loss = (who) => mean(rows, (r) => yesNoLoss(r[key], who)).toFixed(4);
    const diff = range(rows.map((r) => yesNoLoss(r[key], "model") - yesNoLoss(r[key], "average")));
    console.log(`  ${name.padEnd(10)} expected ${percent(mean(rows, (r) => r[key].model))}, happened ${percent(mean(rows, (r) => r[key].actual))}; log loss model ${loss("model")}, league average ${loss("average")}; difference ${signedRange(diff)}`);
  }
  [1, 2, 3].forEach((line, i) => {
    const sides = rows.flatMap((r) => r.teamGoals[i]);
    const loss = (who) => mean(sides, (x) => yesNoLoss(x, who)).toFixed(4);
    const diff = range(rows.map((r) => mean(r.teamGoals[i], (x) => yesNoLoss(x, "model") - yesNoLoss(x, "average"))));
    console.log(`  Team ${line}+    expected ${percent(mean(sides, (x) => x.model))}, happened ${percent(mean(sides, (x) => x.actual))}; log loss model ${loss("model")}, league average ${loss("average")}; difference ${signedRange(diff)}`);
  });
}

function reportBets(sets, title = "one of each set per matchday") {
  console.log(`\nSuggested bets, ${title}`);
  for (const name of new Set(sets.map((s) => s.name))) {
    const group = sets.filter((s) => s.name === name);
    const expected = group.reduce((total, s) => total + s.chance, 0);
    const margin = 1.96 * Math.sqrt(group.reduce((total, s) => total + s.chance * (1 - s.chance), 0));
    const back = mean(group, (s) => (s.won ? 1 / s.chance : 0));
    console.log(`  ${name.padEnd(24)} won ${group.filter((s) => s.won).length} of ${group.length}, expected ${expected.toFixed(1)} (normal range ${Math.max(0, expected - margin).toFixed(0)} to ${(expected + margin).toFixed(0)}); ${back.toFixed(2)} back per 1 staked at fair odds`);
    const legs = group.reduce((total, s) => total + s.bets.length, 0);
    const legsExpected = group.reduce((total, s) => total + s.bets.reduce((t, b) => t + b.chance, 0), 0);
    console.log(`  ${"".padEnd(24)} single bets inside: won ${percent(group.reduce((total, s) => total + s.legsWon, 0) / legs)}, expected ${percent(legsExpected / legs)} (${legs})`);
  }
}

async function main() {
  const codes = LEAGUE === "COMBINED" ? ["PPL", "PD", "PL", "SA"] : [LEAGUE];
  if (COMPETITIONS[codes[0]]?.type !== "LEAGUE") throw new Error("Use COMBINED or the code of a country league: PPL, PD, PL or SA.");
  console.log(codes.map((code) => COMPETITIONS[code].name).join(", "));
  const envFile = path.join(__dirname, "..", ".env");
  if (require("node:fs").existsSync(envFile)) process.loadEnvFile(envFile);
  const store = openStore(DATABASE_FILE);
  const get = createClient({ apiKey: process.env.FOOTBALL_DATA_API_KEY });
  const matches = createMatches({ store, get });
  const leagues = await Promise.all(codes.map((code) => matches.loadSeasons(code)));
  store.close();
  for (const { problem } of leagues.flat()) if (problem) console.warn(`Using stored results. ${problem}`);
  // The oldest season is only used as history for the next one.
  if (LEAGUE === "COMBINED") {
    const finished = leagues.map((seasons) => seasons.map((s) => s.matches.filter(isFinished)));
    const rounds = [1, 2, 3].flatMap((s) => replayCombined(codes.map((code, i) => ({ code, season: finished[i][s], previousSeason: finished[i][s - 1] }))));
    reportBets(rounds, "one of each combined set per week");
    return;
  }
  const [loaded] = leagues;
  const seasons = loaded.map((s) => s.matches.filter(isFinished));
  const all = [];
  const bets = [];
  for (let s = 1; s < seasons.length; s++) {
    const rows = seasons[s].map((game) => predictBefore(game, seasons[s], seasons[s - 1])).filter(Boolean);
    report(`${loaded[s].season}-${String(loaded[s].season + 1).slice(2)} (${seasons[s].length - rows.length} more had no odds)`, rows);
    all.push(...rows);
    bets.push(...replayBets(loaded[s].matches, seasons[s], seasons[s - 1]));
  }
  report("All seasons", all);
  reportDetails(all);
  reportBets(bets);
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exit(1); });
module.exports = { predictBefore };
