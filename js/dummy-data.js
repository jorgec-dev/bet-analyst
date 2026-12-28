/*
 * DUMMY DATA, only used with ?demo in the address. Teams and results are invented.
 * Same shape as the server's /api/matches.
 */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.dummyData = (() => {
  // attack / defence only drive the fake results; the model never sees them.
  const TEAMS = [
    { id: 1, name: "Northbridge United", tla: "NBU", attack: 1.45, defence: 0.75 },
    { id: 2, name: "Harbour City", tla: "HAR", attack: 1.3, defence: 0.85 },
    { id: 3, name: "Kingsmoor Athletic", tla: "KNG", attack: 1.2, defence: 0.9 },
    { id: 4, name: "Redvale Rovers", tla: "RED", attack: 1.1, defence: 1.05 },
    { id: 5, name: "Eastmere Town", tla: "EAS", attack: 1.0, defence: 0.85 },
    { id: 6, name: "Silverford", tla: "SIL", attack: 1.0, defence: 1.0 },
    { id: 7, name: "Oakhurst Albion", tla: "OAK", attack: 0.9, defence: 1.1 },
    { id: 8, name: "Westhaven", tla: "WES", attack: 0.85, defence: 1.0 },
    { id: 9, name: "Millbrook County", tla: "MIL", attack: 0.8, defence: 1.25 },
    { id: 10, name: "Thornbury Wanderers", tla: "THO", attack: 0.65, defence: 1.35 },
  ];
  const PLAYED_MATCHDAYS = 16; // of 18, so every team has at least 15 results
  const KICKOFFS = [[0, 12, 30], [0, 15, 0], [0, 15, 0], [0, 17, 30], [1, 16, 0]]; // [day offset, h, m]

  // Seeded generator: the same results on every load.
  function createRandom(seed) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sampleGoals(random, mean) {
    const limit = Math.exp(-mean);
    let goals = 0;
    for (let p = random(); p > limit; p *= random()) goals++;
    return goals;
  }

  // Double round robin (circle method); the second half reverses venues.
  function buildRounds() {
    const n = TEAMS.length;
    const order = TEAMS.slice();
    const firstHalf = [];
    for (let round = 0; round < n - 1; round++) {
      const pairs = [];
      for (let i = 0; i < n / 2; i++) {
        const pair = [order[i], order[n - 1 - i]];
        const swap = i === 0 ? round % 2 : i % 2;
        pairs.push(swap ? pair.reverse() : pair);
      }
      firstHalf.push(pairs);
      order.splice(1, 0, order.pop());
    }
    return firstHalf.concat(firstHalf.map((pairs) => pairs.map(([h, a]) => [a, h])));
  }

  // Dates are relative to today so the upcoming fixtures never go stale.
  function kickoff(matchday, slot) {
    const date = new Date();
    const daysToSaturday = (6 - date.getDay() + 7) % 7 || 7;
    const weeks = matchday - PLAYED_MATCHDAYS - 1;
    const breakWeek = weeks < 0 ? 7 : 0; // keeps every played match in the past
    const [day, hours, minutes] = KICKOFFS[slot];
    date.setDate(date.getDate() + daysToSaturday + weeks * 7 - breakWeek + day);
    date.setHours(hours, minutes, 0, 0);
    return date.toISOString();
  }

  function buildMatches() {
    const random = createRandom(2026);
    const publicTeam = ({ id, name, tla }) => ({ id, name, tla });
    return buildRounds().flatMap((pairs, round) =>
      pairs.map(([home, away], slot) => {
        const matchday = round + 1;
        const finished = matchday <= PLAYED_MATCHDAYS;
        const goals = finished
          ? {
              home: sampleGoals(random, 1.5 * home.attack * away.defence),
              away: sampleGoals(random, 1.2 * away.attack * home.defence),
            }
          : { home: null, away: null };
        return {
          id: matchday * 100 + slot,
          utcDate: kickoff(matchday, slot),
          status: finished ? "FINISHED" : "TIMED",
          matchday,
          homeTeam: publicTeam(home),
          awayTeam: publicTeam(away),
          score: { fullTime: goals },
        };
      })
    );
  }

  return {
    async getMatches() {
      return { competition: { name: "Demo League", code: "DEMO", type: "LEAGUE" }, matches: buildMatches(), history: [] };
    },
  };
})();
