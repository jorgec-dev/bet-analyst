/* Which games are being played now, and when to look again. No DOM access here. */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.live = (() => {
  const MINUTE = 60 * 1000;
  const LONGEST_GAME = 3 * 60 * MINUTE; // same as LIVE_WINDOW in lib/matches.js
  const LABELS = { IN_PLAY: "In play", PAUSED: "Half-time", SUSPENDED: "Suspended" };

  const kickoff = (m) => Date.parse(m.utcDate);

  // Games under way, earliest first. A game that should have started stays on the
  // list without a score until the feed catches up.
  function liveGames(matches, now = Date.now()) {
    return matches
      .filter((m) => (LABELS[m.status] || m.status === "TIMED") && kickoff(m) <= now && now - kickoff(m) < LONGEST_GAME)
      .sort((a, b) => kickoff(a) - kickoff(b))
      .map((match) => ({ match, label: LABELS[match.status] || "Waiting for the first update" }));
  }

  const nextGame = (matches, now = Date.now()) => matches
    .filter((m) => ["TIMED", "SCHEDULED"].includes(m.status) && kickoff(m) > now)
    .sort((a, b) => kickoff(a) - kickoff(b))[0] ?? null;

  // Every minute during games, otherwise at the next kick-off or in half an hour.
  function refreshDelay(matches, now = Date.now()) {
    if (liveGames(matches, now).length) return MINUTE;
    const next = nextGame(matches, now);
    return Math.min(30 * MINUTE, next ? Math.max(1000, kickoff(next) - now + 1000) : Infinity);
  }

  return { liveGames, nextGame, refreshDelay };
})();
