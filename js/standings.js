/* League table, worked out from this season's results. No DOM access here. */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.standings = (() => {
  const RECENT = 5; // results shown as current form
  const counts = (m) =>
    ["FINISHED", "AWARDED"].includes(m.status) && m.score.fullTime.home !== null && m.score.fullTime.away !== null;

  // The games that count for a table. A cup has one only for its league phase.
  const tableGames = (competition, matches) =>
    (competition.type === "CUP" ? matches.filter((m) => m.stage === "LEAGUE_STAGE") : matches);

  // One row per team, best first. Teams level on points are split by goal
  // difference and then goals scored, the order football-data.org uses.
  function leagueTable(matches) {
    const rows = new Map();
    for (const { homeTeam, awayTeam } of matches) {
      for (const team of [homeTeam, awayTeam]) {
        if (!rows.has(team.id)) rows.set(team.id, { team, played: 0, wins: 0, draws: 0, losses: 0, scored: 0, conceded: 0, recent: [] });
      }
    }
    const played = matches.filter(counts).sort((a, b) => Date.parse(a.utcDate) - Date.parse(b.utcDate));
    for (const { homeTeam, awayTeam, score: { fullTime } } of played) {
      for (const [team, scored, conceded] of [[homeTeam, fullTime.home, fullTime.away], [awayTeam, fullTime.away, fullTime.home]]) {
        const row = rows.get(team.id);
        const result = scored > conceded ? "W" : scored < conceded ? "L" : "D";
        row[{ W: "wins", D: "draws", L: "losses" }[result]] += 1;
        row.played += 1;
        row.scored += scored;
        row.conceded += conceded;
        row.recent = [...row.recent, result].slice(-RECENT);
      }
    }
    return [...rows.values()]
      .map((r) => ({ ...r, difference: r.scored - r.conceded, points: r.wins * 3 + r.draws }))
      .sort((a, b) => b.points - a.points || b.difference - a.difference || b.scored - a.scored ||
        a.team.name.localeCompare(b.team.name))
      .map((row, i) => ({ position: i + 1, ...row }));
  }

  return { leagueTable, tableGames };
})();
