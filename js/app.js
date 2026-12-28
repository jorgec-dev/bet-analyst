/* Page state and rendering. */
(() => {
  const { data, model, bets, standings, charts } = window.BetAnalyst;
  const { el } = charts;
  const $ = (id) => document.getElementById(id);

  const HOME = "var(--home)";
  const DRAW = "var(--neutral-mark)";
  const AWAY = "var(--away)";
  const SHOWN_GOALS = 5; // score grid shows 0..5 per side

  const VIEWS = ["games", "bets", "table", "form"]; // also the #address of each page
  const viewFromAddress = () => (VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "games");

  const state = {
    view: viewFromAddress(),
    leagues: new Map(), // code -> { analysis, matches, updatedAt, pending, notice } or { error }
    league: "all", // or a league code
    matchday: "next", team: "all", selectedId: null,
  };
  const NEXT_GAMES_WINDOW = 6 * 24 * 60 * 60 * 1000; // from the first upcoming kick-off
  const REFRESH_DELAY = 15 * 1000; // while the server is still collecting results

  const percent = (p) => `${Math.round(p * 100)}%`;
  const odds = (p) => (p < 0.001 ? "999+" : model.fairOdds(p).toFixed(2));
  const formatDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const formatDay = (iso, timeZone) => new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone });
  const formatTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  // SCHEDULED games have a date but no time yet; the feed fills in midnight UTC.
  const timeKnown = (match) => match.status !== "SCHEDULED";
  const kickoffTime = (match) => (timeKnown(match) ? formatTime(match.utcDate) : "Time to be confirmed");
  const kickoffDay = (match) => formatDay(match.utcDate, timeKnown(match) ? undefined : "UTC");

  function table(headers, rows, attrs = {}) {
    return el("table", attrs,
      el("thead", {}, el("tr", {}, ...headers.map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, ...rows.map(([first, ...cells]) =>
        el("tr", {}, el("th", { scope: "row" }, first), ...cells.map((c) => el("td", {}, c))))));
  }

  function legend(items, stroke) {
    return el("div", { class: "legend" }, ...items.map(([name, color]) =>
      el("span", {}, el("i", { class: stroke ? "stroke" : "", style: `background:${color}` }), name)));
  }

  /* ---------- suggested bets ---------- */
  function betSet({ key, name, size, bets: picks, chance }) {
    const heading = el("h4", {}, name);
    if (!picks.length) {
      return el("div", { class: "bet-set" }, heading,
        el("p", { class: "note" }, `Not enough suitable games: it needs ${size}.`));
    }
    return el("div", { class: key === "risky" ? "bet-set risky" : "bet-set" }, heading,
      el("p", { class: "total" }, `Fair odds ${odds(chance)}`),
      el("p", { class: "chance" }, `${percent(chance)} chance of winning`),
      el("ul", {}, ...picks.map((b) => el("li", {},
        el("span", {}, b.label),
        el("span", {}, odds(b.chance)),
        el("span", { class: "game" }, `${b.match.homeTeam.name} v ${b.match.awayTeam.name}, ${formatDate(b.match.utcDate)}`)))));
  }

  // One group of sets per country league. The team filter does not change them.
  function renderBets() {
    const analyses = chosenAnalyses().filter((a) => a.competition.type !== "CUP");
    if (!analyses.length) {
      $("bet-list").replaceChildren(el("p", { class: "empty" }, "Suggested bets are only available for country leagues."));
      return;
    }
    $("bet-list").replaceChildren(...analyses.flatMap(({ competition, fixtures }) => {
      const matchday = Number(state.matchday) || bets.nextMatchday(fixtures);
      if (!matchday) return [el("p", { class: "empty" }, `${competition.name}: no upcoming games with odds.`)];
      const { games, sets } = bets.betSets(fixtures, matchday);
      // Say so when matchdays with only a few games left were passed over.
      const start = fixtures.findIndex((f) => f.match.matchday === matchday);
      const skipped = Number(state.matchday) ? []
        : [...new Set(fixtures.slice(0, start).map((f) => f.match.matchday))].filter(Boolean).sort((a, b) => a - b);
      const skippedNote = skipped.length
        ? ` Matchday ${skipped.join(" and ")} ${skipped.length > 1 ? "have" : "has"} too few games left for all four sets.` +
          (state.league === "all" ? "" : " Choose a matchday in the menu above to see its bets.")
        : "";
      return [
        el("h3", {}, `${competition.name}, matchday ${matchday}`),
        el("p", { class: "note" }, `Chosen from ${games} ${games === 1 ? "game" : "games"} still to be played.${skippedNote}`),
        el("div", { class: "bet-sets" }, ...sets.map(betSet)),
      ];
    }));
  }

  /* ---------- fixture list ---------- */
  const chosenLeagues = () =>
    [...state.leagues].filter(([code]) => state.league === "all" || code === state.league).map(([, league]) => league);
  const chosenAnalyses = () => chosenLeagues().filter((l) => l.analysis).map((l) => l.analysis);
  const leagueFixtures = () =>
    chosenAnalyses().flatMap((a) => a.fixtures).sort((a, b) => Date.parse(a.match.utcDate) - Date.parse(b.match.utcDate));

  function visibleFixtures() {
    const fixtures = leagueFixtures();
    const windowEnd = fixtures.length ? Date.parse(fixtures[0].match.utcDate) + NEXT_GAMES_WINDOW : 0;
    const inPeriod = (match) =>
      state.matchday === "all" ||
      (state.matchday === "next" ? Date.parse(match.utcDate) < windowEnd : match.matchday === Number(state.matchday));
    return fixtures.filter(({ match }) =>
      inPeriod(match) &&
      (state.team === "all" || [match.homeTeam.id, match.awayTeam.id].includes(Number(state.team))));
  }

  function fixtureButton({ competition, match, prediction }) {
    const time = state.league === "all"
      ? `${kickoffTime(match)}, ${competition.name}` : kickoffTime(match);
    const outcomes = prediction ? [prediction.home, prediction.draw, prediction.away] : [];
    const best = Math.max(...outcomes);
    const button = el("button", {
      type: "button", class: "fixture", "data-id": match.id,
      "aria-current": String(match.id === state.selectedId),
      "aria-label": `${match.homeTeam.name} v ${match.awayTeam.name}, ${time}. ` +
        (prediction ? `Home ${odds(outcomes[0])}, draw ${odds(outcomes[1])}, away ${odds(outcomes[2])}` : "No odds, too few results"),
    },
      el("span", { class: "teams" },
        el("span", {}, match.homeTeam.name),
        el("span", {}, match.awayTeam.name),
        el("span", { class: "time" }, time)),
      ...(prediction
        ? outcomes.map((p) => el("span", { class: p === best ? "odd best" : "odd" }, odds(p)))
        : ["–", "–", "–"].map((dash) => el("span", { class: "odd" }, dash))));
    button.addEventListener("click", () => selectMatch(match.id));
    return button;
  }

  function renderFixtures(fixtures) {
    if (!fixtures.length) {
      $("fixtures").replaceChildren(el("p", { class: "empty" }, leagueFixtures().length
        ? "No upcoming games match these filters."
        : "No upcoming games are scheduled."));
      return;
    }
    const nodes = [];
    let currentDay = null;
    for (const fixture of fixtures) {
      const day = kickoffDay(fixture.match);
      if (day !== currentDay) {
        currentDay = day;
        nodes.push(el("div", { class: "day" }, el("div", {}, day), el("span", {}, "1"), el("span", {}, "X"), el("span", {}, "2")));
      }
      nodes.push(fixtureButton(fixture));
    }
    // A background refresh must not take the keyboard focus away.
    const focusedId = document.activeElement?.dataset?.id;
    $("fixtures").replaceChildren(...nodes);
    if (focusedId) $("fixtures").querySelector(`[data-id="${focusedId}"]`)?.focus({ preventScroll: true });
  }

  function selectMatch(id) {
    state.selectedId = id;
    document.querySelectorAll(".fixture").forEach((b) =>
      b.setAttribute("aria-current", String(Number(b.dataset.id) === id)));
    renderMatch();
    // On narrow screens the analysis sits below the list, so move to it.
    if (matchMedia("(max-width: 820px)").matches) {
      $("match").scrollIntoView();
      $("match").focus({ preventScroll: true });
    }
  }

  /* ---------- selected match ---------- */
  function outcomeBlock({ home, away, prediction }) {
    const parts = [
      [`${home.team.name} win`, prediction.home, HOME],
      ["Draw", prediction.draw, DRAW],
      [`${away.team.name} win`, prediction.away, AWAY],
    ];
    return [
      el("div", { class: "outcomes" }, ...parts.map(([label, p]) =>
        el("div", {},
          el("div", { class: "label" }, label),
          el("div", { class: "chance" }, percent(p)),
          el("div", {}, `Fair odds ${odds(p)}`)))),
      el("div", { class: "split", "aria-hidden": "true" }, ...parts.map(([, p, color]) =>
        el("span", { style: `flex:${p} 0 0;background:${color}` }))),
      el("p", { class: "note" },
        `Expected goals: ${home.team.name} ${prediction.expected.home.toFixed(2)}, ${away.team.name} ${prediction.expected.away.toFixed(2)}.`),
    ];
  }

  function scoreGrid({ home, away, prediction }) {
    const goals = [...Array(SHOWN_GOALS + 1).keys()];
    const cells = goals.flatMap((h) => goals.map((a) => prediction.grid[h][a]));
    const top = Math.max(...cells);
    const covered = cells.reduce((a, b) => a + b, 0);
    return el("div", {},
      el("h3", {}, "Correct score"),
      el("p", { class: "note" }, `Chance of each score, in %. The most likely is outlined. Other scores: ${percent(1 - covered)}.`),
      el("table", { class: "scores" },
        el("thead", {},
          el("tr", {}, el("td", {}), el("th", { colspan: goals.length, class: "axis-name", scope: "colgroup" }, `${away.team.name} goals`)),
          el("tr", {}, el("th", { scope: "col", title: `${home.team.name} goals` }, home.team.tla), ...goals.map((a) => el("th", { scope: "col" }, String(a))))),
        el("tbody", {}, ...goals.map((h) =>
          el("tr", {}, el("th", { scope: "row" }, String(h)), ...goals.map((a) => {
            const p = prediction.grid[h][a];
            // One hue, light to dark; capped so the text stays readable.
            const strength = Math.round((p / top) * 55);
            return el("td", {
              class: p === top ? "top" : "",
              style: `background:color-mix(in srgb, var(--home) ${strength}%, var(--surface))`,
            }, (p * 100).toFixed(1));
          }))))));
  }

  function marketsTable({ prediction }) {
    return el("div", {},
      el("h3", {}, "Goals and double chance"),
      table(["Market", "Chance", "Fair odds"], prediction.markets.map((m) => [m.name, percent(m.chance), odds(m.chance)])));
  }

  function comparisonTable({ home, away }) {
    const row = (label, pick) => [label, String(pick(home)), String(pick(away))];
    return table(["Last 15 games", home.team.tla, away.team.tla], [
      row("Won, drawn, lost", (p) => `${p.wins}-${p.draws}-${p.losses}`),
      row("Points", (p) => p.points),
      row("Goals scored per game", (p) => p.scored.toFixed(2)),
      row("Goals conceded per game", (p) => p.conceded.toFixed(2)),
      row("Clean sheets", (p) => p.cleanSheets),
      row("Both teams scored", (p) => p.bothScored),
      row("Over 2.5 goals", (p) => p.over25),
    ]);
  }

  function resultsTable({ team, games }) {
    return el("div", { class: "scroll" },
      el("h3", {}, team.name),
      table(["Date", "Opponent", "Score", "Result"], [...games].reverse().map((g) =>
        [formatDate(g.date), `${g.opponent.name} (${g.atHome ? "H" : "A"})`, `${g.scored}-${g.conceded}`, g.result])));
  }

  function renderMatch() {
    charts.hideTip();
    const container = $("match");
    const fixture = leagueFixtures().find((f) => f.match.id === state.selectedId);
    container.hidden = !fixture;
    if (!fixture) return;

    // Keep the results list open when switching games.
    const resultsOpen = container.querySelector("details")?.open;
    const { competition, match, home, away } = fixture;
    const heading = [
      el("h2", { id: "match-title" }, `${home.team.name} v ${away.team.name}`),
      el("p", { class: "note" }, `${competition.name}. ${kickoffDay(match)}, ${timeKnown(match) ? kickoffTime(match) : "time to be confirmed"}.${match.matchday ? ` Matchday ${match.matchday}.` : ""}`),
    ];
    if (competition.type === "CUP") {
      heading.push(el("p", { class: "note" },
        `The last 15 games are league and ${competition.name} games. Some leagues are stronger than others, and the odds do not account for that.`));
    }
    if (!fixture.prediction) {
      const found = [home, away].map((p) => `${p.team.name} has ${p.games.length}`).join(" and ");
      container.replaceChildren(...heading,
        el("p", { class: "empty" }, `No odds for this game. They need ${model.SAMPLE_SIZE} finished games per team, and ${found}.`),
        el("div", { class: "pair" }, resultsTable(home), resultsTable(away)));
      return;
    }

    const sides = [{ profile: home, color: HOME }, { profile: away, color: AWAY }];
    const maxGoals = Math.max(1, ...sides.flatMap(({ profile }) => profile.games.flatMap((g) => [g.scored, g.conceded])));
    const pointsPlot = el("div", { class: "plot" });
    const goalPlots = sides.map(() => el("div", { class: "plot" }));

    container.replaceChildren(
      ...heading,
      ...outcomeBlock(fixture),
      el("div", { class: "block pair" }, ...sides.map(({ profile, color }, i) =>
        el("div", {},
          el("h3", {}, `${profile.team.name}, goals in each game`),
          legend([["Scored", color], ["Conceded", DRAW]]),
          goalPlots[i]))),
      el("div", { class: "block pair" },
        el("div", {},
          el("h3", {}, "Points collected"),
          legend(sides.map(({ profile, color }) => [profile.team.name, color]), true),
          pointsPlot),
        comparisonTable(fixture)),
      el("div", { class: "block pair" }, scoreGrid(fixture), marketsTable(fixture)),
      el("details", resultsOpen ? { open: "" } : {},
        el("summary", {}, "Show every result used"),
        el("div", { class: "pair", style: "margin-top:12px" }, resultsTable(home), resultsTable(away))));

    // Charts measure their container, so draw them once it is in the page.
    sides.forEach((side, i) => charts.goalsChart(goalPlots[i], { ...side, maxGoals, formatDate }));
    charts.pointsChart(pointsPlot, { series: sides });
  }

  /* ---------- league table ---------- */
  const formStrip = (results) => el("span", { class: "form" }, ...results.map((r) => el("span", { class: r }, r)));

  function leagueTable({ name, analysis, matches }, showName) {
    const rows = standings.leagueTable(matches);
    const played = rows.reduce((total, r) => total + r.played, 0) / 2;
    return el("div", { class: "league-table" },
      ...(showName ? [el("h3", {}, name)] : []),
      el("p", { class: "note" }, `${showName ? "" : `${analysis.competition.name}. `}${played} of ${matches.length} games played. Teams level on points are ordered by goal difference, then goals scored.`),
      el("div", { class: "scroll" }, table(
        ["#", "Team", "Points", "Played", "Won", "Drawn", "Lost", "For", "Against", "Difference", "Last 5, latest on the right"],
        rows.map((r) => [
          String(r.position), r.team.name, el("span", { class: "points" }, String(r.points)), String(r.played), String(r.wins), String(r.draws), String(r.losses),
          String(r.scored), String(r.conceded), r.difference > 0 ? `+${r.difference}` : String(r.difference), formStrip(r.recent),
        ]))));
  }

  // Cups are left out: they are played in rounds or groups, not one table.
  function renderTable() {
    const leagues = chosenLeagues().filter((l) => l.analysis && l.analysis.competition.type !== "CUP");
    $("league-table").replaceChildren(...(leagues.length
      ? leagues.map((l) => leagueTable(l, leagues.length > 1))
      : [el("p", { class: "empty" }, "League tables are only available for country leagues.")]));
  }

  /* ---------- all teams ---------- */
  function teamsTable({ profiles }) {
    const ranked = [...profiles].sort((a, b) =>
      b.points - a.points || (b.scored - b.conceded) - (a.scored - a.conceded));
    return el("div", { class: "scroll" }, table(
      ["Team", "Form, latest on the right", "Points", "Scored", "Conceded", "Attack", "Defence"],
      ranked.map((p) => [
        p.team.name,
        formStrip(p.games.map((g) => g.result)),
        String(p.points), p.scored.toFixed(2), p.conceded.toFixed(2), p.attack.toFixed(2), p.defence.toFixed(2),
      ])));
  }

  function renderTeams() {
    const analyses = chosenAnalyses().filter((a) => a.profiles.length);
    if (analyses.length <= 1) {
      $("teams").replaceChildren(...analyses.map(teamsTable));
      return;
    }
    // Ratings are relative to each competition, so they get separate tables.
    const open = new Set([...$("teams").querySelectorAll("details[open]")].map((d) => d.dataset.code));
    $("teams").replaceChildren(...analyses.map((a) =>
      el("details", { "data-code": a.competition.code, ...(open.has(a.competition.code) ? { open: "" } : {}) },
        el("summary", {}, a.competition.name), teamsTable(a))));
  }

  function renderFiltered() {
    const fixtures = visibleFixtures();
    if (!fixtures.some((f) => f.match.id === state.selectedId)) state.selectedId = fixtures[0]?.match.id ?? null;
    renderFixtures(fixtures);
    renderMatch();
  }

  // Only the page being shown is drawn; charts need a measurable width.
  function renderView() {
    document.querySelectorAll("[data-view]").forEach((s) => { s.hidden = s.dataset.view !== state.view; });
    const filters = [...document.querySelectorAll(".filters [data-for]")];
    for (const f of filters) f.hidden = !f.dataset.for.split(" ").includes(state.view);
    document.querySelector(".filters").hidden = $("league-label").hidden && filters.every((f) => f.hidden);
    document.querySelectorAll(".views a").forEach((a) => {
      if (a.hash === `#${state.view}`) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    charts.hideTip();
    if (!chosenAnalyses().length) return;
    if (state.view === "games") renderFiltered();
    if (state.view === "bets") renderBets();
    if (state.view === "table") renderTable();
    if (state.view === "form") renderTeams();
  }

  /* ---------- setup ---------- */
  const option = (value, label) => el("option", { value }, label);

  // The game and team choices depend on the league. Keeps choices that still exist.
  function fillFilters() {
    const matchdays = state.league === "all"
      ? [] // matchday numbers mean different weeks in different leagues
      : [...new Set(leagueFixtures().map((f) => f.match.matchday))].filter(Boolean).sort((a, b) => a - b);
    const teams = new Map(chosenAnalyses().flatMap((a) => a.profiles.map((p) => [p.team.id, p.team.name])));
    $("filter-matchday").replaceChildren(
      option("next", "Next games"), option("all", "All upcoming"), ...matchdays.map((d) => option(d, `Matchday ${d}`)));
    $("filter-team").replaceChildren(option("all", "All teams"),
      ...[...teams].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => option(id, name)));
    if (!["next", "all"].includes(state.matchday) && !matchdays.includes(Number(state.matchday))) state.matchday = "next";
    if (state.team !== "all" && !teams.has(Number(state.team))) state.team = "all";
    $("filter-matchday").value = state.matchday;
    $("filter-team").value = state.team;
  }

  function setupFilters() {
    for (const key of ["matchday", "team"]) {
      $(`filter-${key}`).addEventListener("change", (e) => { state[key] = e.target.value; renderView(); });
    }
    $("league").addEventListener("change", (e) => {
      // Matchday numbers do not carry over from one league to another.
      Object.assign(state, { league: e.target.value, matchday: state.matchday === "all" ? "all" : "next" });
      renderAll();
    });
    document.querySelector(".filters").addEventListener("submit", (e) => e.preventDefault());
    addEventListener("hashchange", () => {
      state.view = viewFromAddress();
      renderView();
      scrollTo(0, 0);
    });
    $("demo-flag").hidden = !data.isDemo;
  }

  function setupTheme() {
    const apply = (theme) => {
      document.documentElement.dataset.theme = theme;
      $("theme-toggle").textContent = theme === "dark" ? "Light theme" : "Dark theme";
    };
    let saved = null;
    try { saved = localStorage.getItem("theme"); } catch { /* storage blocked */ }
    apply(saved || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
    $("theme-toggle").addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      apply(next);
      try { localStorage.setItem("theme", next); } catch { /* storage blocked */ }
    });
  }

  // Charts are drawn to fit, so redraw them whenever the match panel changes width.
  function setupResize() {
    let frame = 0;
    let width = 0;
    new ResizeObserver(([entry]) => {
      const newWidth = Math.round(entry.contentRect.width);
      if (!newWidth || newWidth === width) return; // hidden, or only the height changed
      width = newWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { if (!$("results").hidden && state.view === "games") renderMatch(); });
    }).observe($("match"));
  }

  function renderStatus() {
    const leagues = chosenLeagues();
    const showName = state.league === "all";
    const messages = new Map(); // message -> names of the leagues it applies to
    for (const { name, error, notice } of leagues) {
      const message = error || notice;
      if (message) messages.set(message, [...(messages.get(message) || []), name]);
    }
    const lines = [...messages].map(([message, names]) =>
      showName && names.length < leagues.length ? `${names.join(", ")}: ${message}` : message);
    if (leagues.some((l) => l.loading)) lines.unshift("Loading matches…");
    else if (leagues.some((l) => l.pending)) {
      lines.unshift("Still collecting older results. Missing odds will appear on their own, usually within a few minutes.");
    }
    $("status").textContent = lines.join("\n");
    $("status").hidden = !lines.length;

    const times = leagues.map((l) => l.updatedAt).filter(Boolean).sort();
    $("updated").textContent = times.length ? `Updated ${formatDate(times[0])}, ${formatTime(times[0])}` : "";
  }

  function renderAll() {
    renderStatus();
    const ready = chosenAnalyses().length > 0;
    $("results").hidden = !ready; // shown before rendering: charts need a measurable width
    for (const key of ["matchday", "team"]) $(`filter-${key}`).disabled = !ready;
    if (ready) fillFilters();
    renderView();
  }

  async function loadLeague(code, name) {
    try {
      const league = await data.getMatches(code);
      state.leagues.set(code, {
        name, analysis: model.analyse(league), matches: league.matches,
        updatedAt: league.updatedAt, pending: league.pending, notice: league.notice,
      });
      if (league.pending) setTimeout(() => loadLeague(code, name), REFRESH_DELAY);
    } catch (error) {
      console.error(error);
      // A failed refresh keeps the results that are already on the page.
      const previous = state.leagues.get(code);
      state.leagues.set(code, previous?.analysis
        ? { ...previous, pending: false, notice: error.message }
        : { name, error: error.message });
    }
    if (state.league === "all" || state.league === code) renderAll();
  }

  async function start() {
    let leagues;
    try {
      leagues = await data.getLeagues();
    } catch (error) {
      console.error(error);
      state.leagues.set("", { name: "", error: error.message });
      renderAll();
      return;
    }
    // With a single league there is nothing to choose, so only its name is shown.
    const single = leagues.length === 1;
    const label = ({ name, country }) => (country ? `${name}, ${country}` : name);
    $("league").replaceChildren(option("all", "All leagues"), ...leagues.map((l) => option(l.code, label(l))));
    $("league-label").hidden = single;
    $("league-name").textContent = single ? label(leagues[0]) : "";
    state.league = leagues[0].code;
    $("league").value = state.league;

    for (const { code, name } of leagues) state.leagues.set(code, { name, loading: true });
    renderAll();
    for (const { code, name } of leagues) loadLeague(code, name);
  }

  setupTheme();
  setupFilters();
  setupResize();
  start();
})();
