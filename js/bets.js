/*
 * The sets of bets, picked from the model's chances: six for a league's matchday
 * and ten for all leagues combined. No DOM access here.
 */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.bets = (() => {
  // Shorter odds than this are likely to win but pay almost nothing.
  const MIN_ODDS = 1.3;
  // The risky set uses only results the model gives 40% or less.
  const MIN_RISKY_ODDS = 2.5;
  const FULL_SET = 5; // games needed to make every set of a league
  const GOAL_LINES = [1, 2, 3];
  const ROUND_LENGTH = 7 * 24 * 60 * 60 * 1000;
  const NAMES = {
    single: "Best single bet",
    double: "Two best bets combined",
    three: "Three best bets combined",
    five: "Five best bets combined",
    ten: "Ten best bets combined",
    risky: "High risk, high return",
    risky10: "High risk, ten bets",
    goals: "Goals by three teams",
    topGoals: "Goals by the top teams",
    safe: "Safe bet, three teams",
    safe10: "Safe bet, ten teams",
  };
  // A game moved further than this from the rest of its matchday is left out.
  const MATCHDAY_SPREAD = 4 * 24 * 60 * 60 * 1000;

  const kickoff = (match) => Date.parse(match.utcDate);

  // The matches of one matchday that are played around the same time.
  function matchdayGames(matches, matchday) {
    const games = matches.filter((m) => m.matchday === matchday).sort((a, b) => kickoff(a) - kickoff(b));
    if (!games.length) return [];
    const middle = kickoff(games[Math.floor(games.length / 2)]);
    return games.filter((m) => Math.abs(kickoff(m) - middle) <= MATCHDAY_SPREAD);
  }

  // The first matchday with enough rated games left for every set, or else the
  // first with any. One postponed game does not count as the next matchday.
  function nextMatchday(fixtures) {
    const rated = fixtures.filter((f) => f.prediction && f.match.matchday).map((f) => f.match);
    const days = [...new Set(rated.map((m) => m.matchday))]
      .map((matchday) => ({ matchday, games: matchdayGames(rated, matchday) }))
      .sort((a, b) => kickoff(a.games[0]) - kickoff(b.games[0]));
    return (days.find((d) => d.games.length >= FULL_SET) || days[0])?.matchday ?? null;
  }

  // Every bet says which final scores win it.
  function results({ competition, match, prediction: p }) {
    const { homeTeam: home, awayTeam: away } = match;
    return [
      { pick: "1", label: `${home.name} to win`, chance: p.home, wins: (h, a) => h > a },
      { pick: "X", label: "Draw", chance: p.draw, wins: (h, a) => h === a },
      { pick: "2", label: `${away.name} to win`, chance: p.away, wins: (h, a) => h < a },
      { pick: "1X", label: `${home.name} to win or draw`, chance: p.home + p.draw, wins: (h, a) => h >= a },
      { pick: "X2", label: `${away.name} to win or draw`, chance: p.away + p.draw, wins: (h, a) => h <= a },
    ].map((bet) => ({ competition, match, grid: p.grid, ...bet }));
  }

  // Goals scored by one team: 1 or more, 2 or more, 3 or more.
  function goals({ competition, match, prediction: { grid } }) {
    return [match.homeTeam, match.awayTeam].flatMap((team, side) => GOAL_LINES.map((line) => {
      const wins = (h, a) => (side ? a : h) >= line;
      return {
        competition, match, grid, team, wins, pick: `${line}+`, chance: gridChance(grid, wins),
        label: `${team.name} to score ${line === 1 ? "a goal" : `${line} or more`}`,
      };
    }));
  }

  // The chance of a final score that passes the test.
  const gridChance = (grid, test) =>
    grid.reduce((total, row, h) => total + row.reduce((sum, p, a) => sum + (test(h, a) ? p : 0), 0), 0);

  const byChance = (a, b) => b.chance - a.chance;
  const likeliest = (list) => list.filter((b) => 1 / b.chance >= MIN_ODDS).sort(byChance)[0];

  // The likeliest allowed bet of each game, best first. One bet per game, since
  // bets on the same game depend on each other and cannot simply be multiplied.
  function ranked(fixtures, picks, minOdds) {
    return fixtures
      .map((f) => results(f)
        .filter((b) => picks.includes(b.pick) && 1 / b.chance >= minOdds)
        .sort(byChance)[0])
      .filter(Boolean)
      .sort(byChance);
  }

  // The chance that every bet wins. Two bets on one game are read from its score grid.
  function combinedChance(bets) {
    const games = new Map();
    for (const b of bets) games.set(b.match.id, [...(games.get(b.match.id) || []), b]);
    return [...games.values()].reduce((total, list) =>
      total * (list.length === 1 ? list[0].chance : gridChance(list[0].grid, (h, a) => list.every((b) => b.wins(h, a)))), 1);
  }

  // A set with too few games to choose from has no bets.
  function makeSet(key, from, size) {
    const bets = size && from.length >= size ? from.slice(0, size) : [];
    return { key, name: NAMES[key], size, bets, chance: bets.length ? combinedChance(bets) : null };
  }

  function choices(rated) {
    return {
      best: ranked(rated, ["1", "2", "1X", "X2"], MIN_ODDS),
      risky: ranked(rated, ["1", "X", "2"], MIN_RISKY_ODDS),
      // Safety comes first here, so odds shorter than MIN_ODDS are allowed.
      safe: ranked(rated, ["1X", "X2"], 1),
    };
  }

  // The six sets of one league's matchday. Returns { games, sets }.
  function betSets(fixtures, matchday) {
    const wanted = new Set(matchdayGames(fixtures.map((f) => f.match), matchday).map((m) => m.id));
    const rated = fixtures.filter((f) => f.prediction && wanted.has(f.match.id));
    const { best, risky, safe } = choices(rated);
    return {
      games: rated.length,
      sets: [
        makeSet("single", best, 1), makeSet("double", best, 2), makeSet("five", best, 5), makeSet("risky", risky, 2),
        makeSet("goals", rated.map((f) => likeliest(goals(f))).filter(Boolean).sort(byChance), 3),
        makeSet("safe", safe, 3),
      ],
    };
  }

  // Matchday numbers differ between leagues, so a round of all leagues is the week
  // from the next kick-off. Only each team's next game counts: later ones depend on it.
  function roundGames(fixtures) {
    const sorted = [...fixtures].sort((a, b) => kickoff(a.match) - kickoff(b.match));
    const seen = new Set();
    return sorted.filter(({ match }) => {
      const teams = [match.homeTeam.id, match.awayTeam.id];
      const isNext = !teams.some((id) => seen.has(id));
      teams.forEach((id) => seen.add(id));
      return isNext && kickoff(match) - kickoff(sorted[0].match) < ROUND_LENGTH;
    });
  }

  // The ten sets over all leagues. topTeams: ids of the top three of each table.
  // Returns { fixtures, sets }, with the rated games they were chosen from.
  function combinedSets(allFixtures, topTeams) {
    const rated = roundGames(allFixtures).filter((f) => f.prediction);
    const { best, risky, safe } = choices(rated);
    const topGoals = [...new Set(topTeams)]
      .map((id) => likeliest(rated.flatMap(goals).filter((b) => b.team.id === id)))
      .filter(Boolean).sort(byChance);
    return {
      fixtures: rated,
      sets: [
        makeSet("single", best, 1), makeSet("double", best, 2), makeSet("five", best, 5), makeSet("risky", risky, 2),
        makeSet("three", best, 3), makeSet("ten", best, 10), makeSet("risky10", risky, 10),
        makeSet("topGoals", topGoals, topGoals.length),
        makeSet("safe", safe, 3), makeSet("safe10", safe, 10),
      ],
    };
  }

  return { MIN_ODDS, MIN_RISKY_ODDS, ROUND_LENGTH, matchdayGames, nextMatchday, betSets, roundGames, combinedSets };
})();
