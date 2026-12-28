/*
 * Loads matches from the local server (server.js), which calls football-data.org.
 * Adding ?demo to the address uses the invented data in dummy-data.js instead.
 */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.data = (() => {
  const isDemo = new URLSearchParams(location.search).has("demo");

  // Rejects with an Error whose message can be shown to the user.
  async function request(url) {
    if (location.protocol === "file:") {
      throw new Error("Real matches need the local server. Run “npm start” in the project folder, then open http://localhost:3000.");
    }
    let response;
    try {
      response = await fetch(url);
    } catch {
      throw new Error("The local server is not running. Run “npm start” in the project folder, then reload.");
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) throw new Error(body?.error || "Could not load the matches. Reload the page to try again.");
    return body;
  }

  // Resolves to { competition, updatedAt, pending, notice, matches, history }.
  async function getMatches(league) {
    if (isDemo) return BetAnalyst.dummyData.getMatches();
    return request(`/api/matches?league=${encodeURIComponent(league)}`);
  }

  // Resolves to [{ code, name, country }], the leagues switched on in server.js.
  async function getLeagues() {
    if (isDemo) return [{ code: "DEMO", name: "Demo League" }];
    return request("/api/leagues");
  }

  return { isDemo, getLeagues, getMatches };
})();
