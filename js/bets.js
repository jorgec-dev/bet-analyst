/*
 * The four sets of bets for a league matchday, picked from the model's chances.
 * Only match results are used: the model's goals chances were not clearly
 * better than league averages (npm run backtest). No DOM access here.
 */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.bets = (() => {
  // Shorter odds than this are likely to win but pay almost nothing.
  const MIN_ODDS = 1.3;
  // The risky set uses only results the model gives 40% or less.
  const MIN_RISKY_ODDS = 2.5;
  const FULL_SET = 5; // games needed to make every set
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

  function results({ match, prediction: p }) {
    const { homeTeam: home, awayTeam: away } = match;
    return [
      { pick: "1", label: `${home.name} to win`, chance: p.home },
      { pick: "X", label: "Draw", chance: p.draw },
      { pick: "2", label: `${away.name} to win`, chance: p.away },
      { pick: "1X", label: `${home.name} to win or draw`, chance: p.home + p.draw },
      { pick: "X2", label: `${away.name} to win or draw`, chance: p.away + p.draw },
    ].map((bet) => ({ match, ...bet }));
  }

  // The likeliest allowed bet of each game, best first. One bet per game, since
  // bets on the same game depend on each other and cannot simply be multiplied.
  function ranked(fixtures, picks, minOdds) {
    return fixtures
      .map((f) => results(f)
        .filter((b) => picks.includes(b.pick) && 1 / b.chance >= minOdds)
        .sort((a, b) => b.chance - a.chance)[0])
      .filter(Boolean)
      .sort((a, b) => b.chance - a.chance);
  }

  // Returns { games, sets }. A set with too few games to choose from has no bets.
  function betSets(fixtures, matchday) {
    const wanted = new Set(matchdayGames(fixtures.map((f) => f.match), matchday).map((m) => m.id));
    const rated = fixtures.filter((f) => f.prediction && wanted.has(f.match.id));
    const best = ranked(rated, ["1", "2", "1X", "X2"], MIN_ODDS);
    const risky = ranked(rated, ["1", "X", "2"], MIN_RISKY_ODDS);
    const set = (key, name, from, size) => {
      const bets = from.length >= size ? from.slice(0, size) : [];
      return { key, name, size, bets, chance: bets.length ? bets.reduce((total, b) => total * b.chance, 1) : null };
    };
    return {
      games: rated.length,
      sets: [
        set("single", "Best single bet", best, 1),
        set("double", "Two best bets combined", best, 2),
        set("five", "Five best bets combined", best, 5),
        set("risky", "High risk, high return", risky, 2),
      ],
    };
  }

  return { MIN_ODDS, MIN_RISKY_ODDS, matchdayGames, nextMatchday, betSets };
})();
