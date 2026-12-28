/*
 * Prediction model: Poisson goals.
 * Each team's attack and defence are rated on its last 15 finished matches,
 * relative to the league average, then corrected in three ways that scored
 * better on past Primeira Liga seasons (npm run backtest). No DOM access here.
 */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.model = (() => {
  const SAMPLE_SIZE = 15;
  const MAX_GOALS = 10; // score grid is 0..10 goals per side
  const MIN_LEAGUE_GAMES = 30; // fewer than this is too few for a goal average
  // 15 games is a small sample, so each rating counts as if the team had also
  // played this many average games. Stops hot or cold runs looking permanent.
  const AVERAGE_GAMES = 4;
  // How far total goals may move from the league average (0 = not at all, 1 = fully).
  // Which team is stronger is easier to predict than how open the game will be.
  const TOTAL_GOALS_WEIGHT = 0.5;
  // Extra weight on 0-0 and 1-1, taken from 1-0 and 0-1 (Dixon-Coles correction).
  // Real games end level more often than independent goals suggest.
  const DRAW_CORRECTION = 0.15;
  const MIN_EXPECTED_GOALS = 0.15;
  const POINTS = { W: 3, D: 1, L: 0 };

  const sum = (list, pick) => list.reduce((total, item) => total + pick(item), 0);
  const byDate = (a, b) => new Date(a.utcDate) - new Date(b.utcDate);

  const isFinished = (m) =>
    m.status === "FINISHED" && m.score.fullTime.home !== null && m.score.fullTime.away !== null;

  // Last 15 finished matches seen from one team's side, oldest first.
  function lastGames(matches, teamId) {
    return matches
      .filter((m) => isFinished(m) && (m.homeTeam.id === teamId || m.awayTeam.id === teamId))
      .sort(byDate)
      .slice(-SAMPLE_SIZE)
      .map((m) => {
        const atHome = m.homeTeam.id === teamId;
        const { home, away } = m.score.fullTime;
        const scored = atHome ? home : away;
        const conceded = atHome ? away : home;
        const result = scored > conceded ? "W" : scored < conceded ? "L" : "D";
        return {
          date: m.utcDate,
          opponent: atHome ? m.awayTeam : m.homeTeam,
          atHome, scored, conceded, result,
          points: POINTS[result],
        };
      });
  }

  function leagueAverages(matches) {
    const finished = matches.filter(isFinished);
    const count = finished.length || 1;
    const home = sum(finished, (m) => m.score.fullTime.home) / count;
    const away = sum(finished, (m) => m.score.fullTime.away) / count;
    return { home, away, perTeam: (home + away) / 2 };
  }

  function teamProfile(matches, team, league) {
    const games = lastGames(matches, team.id);
    const n = games.length || 1;
    const count = (test) => games.filter(test).length;
    const average = league.sampleAverage || 1;
    const scored = sum(games, (g) => g.scored) / n;
    const conceded = sum(games, (g) => g.conceded) / n;
    const rating = (perGame) =>
      (perGame * games.length + average * AVERAGE_GAMES) / (average * (games.length + AVERAGE_GAMES));
    return {
      team, games, scored, conceded,
      points: sum(games, (g) => g.points),
      wins: count((g) => g.result === "W"),
      draws: count((g) => g.result === "D"),
      losses: count((g) => g.result === "L"),
      cleanSheets: count((g) => g.conceded === 0),
      bothScored: count((g) => g.scored > 0 && g.conceded > 0),
      over25: count((g) => g.scored + g.conceded > 2.5),
      attack: rating(scored),    // above 1 = scores more than average
      defence: rating(conceded), // below 1 = concedes less than average
    };
  }

  function poisson(mean) {
    const p = [Math.exp(-mean)];
    for (let k = 1; k <= MAX_GOALS; k++) p.push((p[k - 1] * mean) / k);
    return p;
  }

  // Dixon-Coles weight for the four lowest scores; every other score keeps 1.
  function lowScoreWeight(h, a, expected) {
    if (h === 0 && a === 0) return 1 + expected.home * expected.away * DRAW_CORRECTION;
    if (h === 1 && a === 1) return 1 + DRAW_CORRECTION;
    if (h === 0 && a === 1) return Math.max(0, 1 - expected.home * DRAW_CORRECTION);
    if (h === 1 && a === 0) return Math.max(0, 1 - expected.away * DRAW_CORRECTION);
    return 1;
  }

  function expectedGoals(home, away, league, neutralVenue) {
    const rawHome = (neutralVenue ? league.perTeam : league.home) * home.attack * away.defence;
    const rawAway = (neutralVenue ? league.perTeam : league.away) * away.attack * home.defence;
    // Keep the gap between the teams, but pull the total toward the league's.
    const leagueTotal = league.home + league.away;
    const total = leagueTotal + TOTAL_GOALS_WEIGHT * (rawHome + rawAway - leagueTotal);
    const gap = rawHome - rawAway;
    return {
      home: Math.max(MIN_EXPECTED_GOALS, (total + gap) / 2),
      away: Math.max(MIN_EXPECTED_GOALS, (total - gap) / 2),
    };
  }

  function predict(home, away, league, neutralVenue) {
    const expected = expectedGoals(home, away, league, neutralVenue);
    const homeGoals = poisson(expected.home);
    const awayGoals = poisson(expected.away);
    const weights = homeGoals.map((h, i) => awayGoals.map((a, j) => h * a * lowScoreWeight(i, j, expected)));
    const total = sum(weights, (row) => sum(row, Number));
    // grid[h][a] = probability of the score h-a, normalised to sum to 1
    const grid = weights.map((row) => row.map((p) => p / total));

    const chance = (test) =>
      sum(grid.map((row, h) => sum(row.map((p, a) => (test(h, a) ? p : 0)), Number)), Number);

    const over = (line) => chance((h, a) => h + a > line);
    return {
      expected, grid,
      home: chance((h, a) => h > a),
      draw: chance((h, a) => h === a),
      away: chance((h, a) => h < a),
      markets: [
        { name: "Over 1.5 goals", chance: over(1.5) },
        { name: "Over 2.5 goals", chance: over(2.5) },
        { name: "Under 2.5 goals", chance: 1 - over(2.5) },
        { name: "Over 3.5 goals", chance: over(3.5) },
        { name: "Both teams score", chance: chance((h, a) => h > 0 && a > 0) },
        { name: "Home win or draw", chance: chance((h, a) => h >= a) },
        { name: "Away win or draw", chance: chance((h, a) => h <= a) },
      ],
    };
  }

  // matches: this season's matches in the competition. history: other results
  // that top up each team's last 15, possibly from another league.
  function analyse({ competition, matches, history = [] }) {
    const results = [...matches, ...history];
    const own = results.filter((m) => !m.competitionCode || m.competitionCode === competition.code);
    // Home and away goals come from the competition itself once it has enough games.
    const league = leagueAverages(own.filter(isFinished).length >= MIN_LEAGUE_GAMES ? own : results);
    // Ratings compare a team with the games the samples are drawn from.
    league.sampleAverage = leagueAverages(results).perTeam;

    const isUpcoming = (m) =>
      (m.status === "TIMED" || m.status === "SCHEDULED") && new Date(m.utcDate) > new Date();
    const upcoming = matches.filter(isUpcoming);
    // In a cup, teams that are already out are not worth listing.
    const rated = competition.type === "CUP" ? upcoming : matches;
    const profiles = new Map();
    for (const m of rated) {
      for (const team of [m.homeTeam, m.awayTeam]) {
        if (!profiles.has(team.id)) profiles.set(team.id, teamProfile(results, team, league));
      }
    }
    const fixtures = upcoming
      .sort(byDate)
      .map((match) => {
        const home = profiles.get(match.homeTeam.id);
        const away = profiles.get(match.awayTeam.id);
        // No odds unless both teams have the full 15 games behind them.
        const enough = [home, away].every((p) => p.games.length === SAMPLE_SIZE);
        const neutralVenue = competition.type === "CUP" && match.stage === "FINAL";
        return { competition, match, home, away, prediction: enough ? predict(home, away, league, neutralVenue) : null };
      });
    return { competition, league, profiles: [...profiles.values()], fixtures };
  }

  // Decimal odds with no bookmaker margin.
  const fairOdds = (probability) => 1 / probability;

  return { SAMPLE_SIZE, analyse, fairOdds };
})();
