/* Page state and rendering. */
(() => {
  const { data, model, bets, calculator, standings, live, charts } = window.BetAnalyst;
  const { el } = charts;
  const $ = (id) => document.getElementById(id);

  const HOME = "var(--home)";
  const DRAW = "var(--neutral-mark)";
  const AWAY = "var(--away)";
  const SHOWN_GOALS = 5; // score grid shows 0..5 per side

  const TITLES = { games: "Games", bets: "Suggested bets", table: "League table", form: "Team form" };
  const VIEWS = Object.keys(TITLES); // also the #address of each page
  const viewFromAddress = () => (VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "games");

  const state = {
    view: viewFromAddress(),
    leagues: new Map(), // code -> { analysis, matches, updatedAt, pending, notice } or { error }
    league: "all", // or a league code
    matchday: "next", team: "all", selectedId: null,
  };
  const NEXT_GAMES_WINDOW = 6 * 24 * 60 * 60 * 1000; // from a competition's first upcoming kick-off
  const REFRESH_DELAY = 15 * 1000; // while the server is still collecting results
  const RETRY_DELAY = 30 * 1000; // after a league could not be loaded at all

  const percent = (p) => `${Math.round(p * 100)}%`;
  const odds = (p) => (p < 0.001 ? "999+" : model.fairOdds(p).toFixed(2));
  const formatDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const formatDay = (iso, timeZone) => new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone });
  const formatTime = (iso) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  // SCHEDULED games have a date but no time yet; the feed fills in midnight UTC.
  const timeKnown = (match) => match.status !== "SCHEDULED";
  const kickoffTime = (match) => (timeKnown(match) ? formatTime(match.utcDate) : "Time to be confirmed");
  const kickoffDay = (match) => formatDay(match.utcDate, timeKnown(match) ? undefined : "UTC");

  // The team's icon, or its three letters when there is none. Decorative: the name is always beside it.
  const missingCrests = new Set();
  function crest({ id, tla }) {
    const box = el("span", { class: "crest", "aria-hidden": "true" });
    const showLetters = () => {
      missingCrests.add(id);
      box.classList.add("letters");
      box.replaceChildren(tla);
    };
    if (data.isDemo || missingCrests.has(id)) showLetters();
    else {
      const image = el("img", { alt: "", src: `/crests/${id}.png` });
      image.addEventListener("error", showLetters);
      box.append(image);
    }
    return box;
  }
  const teamName = (team, text = team.name) => el("span", { class: "team-name" }, crest(team), el("span", {}, text));

  // A league's name with its icon. Without an icon only the name is shown.
  function leagueName(code, name) {
    if (data.isDemo || missingCrests.has(code)) return el("span", { class: "league-name" }, name);
    const image = el("img", { alt: "", src: `/crests/${code}.png` });
    const box = el("span", { class: "league-icon", "aria-hidden": "true" }, image);
    image.addEventListener("error", () => {
      missingCrests.add(code);
      box.remove();
    });
    return el("span", { class: "league-name" }, box, el("span", {}, name));
  }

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

  /* ---------- moving between tabs ---------- */
  const isNarrow = () => matchMedia("(max-width: 820px)").matches; // the game sits below the list

  function showMatchPanel(behavior) {
    $("match").scrollIntoView({ behavior });
    $("match").focus({ preventScroll: true });
  }

  // Fades from one tab to the next where the browser supports it.
  function changeView(after) {
    const update = () => {
      state.view = viewFromAddress();
      renderView();
      scrollTo({ top: 0, behavior: "instant" });
      after?.();
    };
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (document.startViewTransition && !calm) document.startViewTransition(update);
    else update();
  }

  let afterChange = null; // runs once the next tab is showing
  function openGames(choice, after) {
    Object.assign(state, choice);
    fillFilters();
    afterChange = after;
    location.hash = "games";
  }
  const openGame = (match) => openGames(
    { matchday: match.matchday, team: "all", selectedId: match.id },
    () => { if (isNarrow()) showMatchPanel("instant"); else $("match").focus({ preventScroll: true }); });
  function teamLink(team) {
    const button = el("button", { type: "button", class: "team-link", title: `See ${team.name}'s upcoming games` }, teamName(team));
    button.addEventListener("click", () => openGames({ matchday: "all", team: team.id, selectedId: null }));
    return button;
  }

  /* ---------- live games ---------- */
  // Shown above every tab.
  function renderLive() {
    const leagues = chosenLeagues().filter((l) => l.matches);
    const games = leagues.flatMap((l) => live.liveGames(l.matches).map((g) => ({ ...g, league: l.analysis.competition })));
    $("live").hidden = !leagues.length;
    if (!games.length) {
      const next = live.nextGame(leagues.flatMap((l) => l.matches));
      $("live").replaceChildren(el("p", { class: "note" }, "No games being played right now." +
        (next ? ` Next: ${next.homeTeam.name} v ${next.awayTeam.name}, ${kickoffDay(next)}, ${timeKnown(next) ? kickoffTime(next) : "time to be confirmed"}.` : "")));
      return;
    }
    const goals = (value) => (value === null ? "–" : value);
    $("live").replaceChildren(
      el("h2", {}, "Live now"),
      el("ul", {}, ...games.map(({ match, label, league }) => el("li", {},
        el("div", { class: "score-line" },
          teamName(match.homeTeam),
          el("span", { class: "score" }, `${goals(match.score.fullTime.home)} - ${goals(match.score.fullTime.away)}`),
          teamName(match.awayTeam)),
        el("div", { class: "state" },
          ...(leagues.length > 1 ? [leagueName(league.code, league.name)] : []),
          el("span", {}, `${label}, kicked off at ${formatTime(match.utcDate)}`))))),
      el("p", { class: "note" }, "Updates every minute. Scores can run behind the real game."));
  }

  /* ---------- suggested bets ---------- */
  const SET_RULES = {
    single: "The likeliest result of the matchday",
    double: "The two likeliest results. Both must win",
    five: "The five likeliest results. All must win",
    risky: "Two results the model gives 40% or less. Both must win",
  };
  // 0.72 -> "about 7 times in 10", 0.12 -> "about 1 time in 8"
  const inWords = (p) => {
    if (p < 0.4) return `about 1 time in ${Math.round(1 / p)}`;
    return p >= 0.95 ? "almost every time" : `about ${Math.round(p * 10)} times in 10`;
  };

  function betLeg(bet, opposite) {
    const { match, pick, label, chance } = bet;
    const time = timeKnown(match) ? formatTime(match.utcDate) : "time to be confirmed";
    const button = el("button", { type: "button", class: "leg" },
      el("span", { class: "pick", "aria-hidden": "true" }, pick),
      el("span", { class: "leg-text" },
        el("strong", {}, label),
        el("span", { class: "leg-game" }, teamName(match.homeTeam), " v ", teamName(match.awayTeam)),
        el("span", {}, `${formatDate(match.utcDate)}, ${time}`),
        ...(opposite ? [el("em", {}, "Goes against the pick in another set")] : [])),
      el("span", { class: "leg-odds" }, el("strong", {}, odds(chance)), el("span", {}, percent(chance))));
    button.addEventListener("click", () => openGame(match));
    return el("li", {}, button);
  }

  function betSet({ key, name, size, bets: picks, chance }, sets, choice) {
    const heading = [el("h4", {}, name), el("p", { class: "note" }, SET_RULES[key])];
    if (!picks.length) {
      return el("section", { class: `bet-set ${key}` }, ...heading,
        el("p", { class: "empty" }, `Not enough games left on this matchday. It needs ${size}.`));
    }
    // Picks on the same game are opposites when no result would win both.
    const others = sets.filter((s) => s.key !== key).flatMap((s) => s.bets);
    const isOpposite = (bet) => others.some((o) => o.match.id === bet.match.id && ![...o.pick].some((r) => bet.pick.includes(r)));
    const toCalculator = el("button", { type: "button", class: "to-calculator" }, "Estimate the return");
    toCalculator.addEventListener("click", () => {
      chooseBet(choice);
      $("calculator").scrollIntoView({ block: "center" });
      $("calc-stake").focus({ preventScroll: true });
    });
    return el("section", { class: `bet-set ${key}` }, ...heading,
      el("div", { class: "bet-total" },
        el("div", {}, el("strong", {}, percent(chance)), el("span", {}, "chance to win")),
        el("div", {}, el("strong", {}, odds(chance)), el("span", {}, "fair odds"))),
      el("div", { class: "meter", "aria-hidden": "true" }, el("span", { style: `width:${chance * 100}%` })),
      el("p", { class: "in-words" }, `Should win ${inWords(chance)}.`),
      el("ul", {}, ...picks.map((b) => betLeg(b, key === "risky" && isOpposite(b)))),
      toCalculator);
  }

  /* ---------- return calculator ---------- */
  const OWN_BET = "own";
  const money = (value) => value.toLocaleString("en-GB", { style: "currency", currency: "EUR" });
  let calcChances = new Map(); // choice -> chance of winning

  function chooseBet(choice) {
    const chance = calcChances.get(choice);
    $("calc-bet").value = choice;
    $("calc-odds").value = chance ? model.fairOdds(chance).toFixed(2) : "";
    renderEstimate();
  }

  // groups: [{ code, name, sets }]. Typed odds are kept while the chosen bet stays the same.
  function fillCalculator(groups) {
    const previous = $("calc-bet").value;
    const previousChance = calcChances.get(previous);
    const options = groups.flatMap(({ code, name, sets }) => sets.filter((s) => s.bets.length)
      .map((s) => ({ choice: `${code}/${s.key}`, chance: s.chance, label: groups.length > 1 ? `${name}: ${s.name}` : s.name })));
    calcChances = new Map(options.map((o) => [o.choice, o.chance]));
    $("calc-bet").replaceChildren(...options.map((o) => option(o.choice, o.label)), option(OWN_BET, "My own bet"));
    if (previous === OWN_BET || (previous && calcChances.get(previous) === previousChance)) $("calc-bet").value = previous;
    else chooseBet(calcChances.has(previous) ? previous : options[0]?.choice ?? OWN_BET);
    renderEstimate();
  }

  function renderEstimate() {
    const fields = [["calc-stake", (n) => n > 0], ["calc-odds", (n) => n > 1]];
    const [stake, price] = fields.map(([id, valid]) => {
      const number = calculator.parseAmount($(id).value);
      const ok = number !== null && valid(number);
      $(id).setAttribute("aria-invalid", String(!ok && $(id).value.trim() !== ""));
      return ok ? number : null;
    });
    if (stake === null || price === null) {
      const wrong = (id) => $(id).getAttribute("aria-invalid") === "true";
      const message = wrong("calc-stake") ? "The stake must be a number above 0, such as 10 or 7.50."
        : wrong("calc-odds") ? "The odds must be a decimal number above 1, such as 2.50."
        : stake === null ? "Enter a stake to see the return." : "Enter the odds to see the return.";
      $("calc-result").replaceChildren(el("p", { class: "note" }, message));
      return;
    }
    const chance = calcChances.get($("calc-bet").value) ?? null;
    const { total, profit, average } = calculator.estimate({ stake, odds: price, chance });
    const figure = (label, value) => el("div", {}, el("dt", {}, label), el("dd", {}, value));
    const lines = [`If it loses, you lose the ${money(stake)} stake.`];
    if (average !== null) {
      lines.push(Math.abs(average) < stake * 0.005
        ? "At these odds you would break even over many bets, if the model is right."
        : `Over many bets like this you would ${average > 0 ? "gain" : "lose"} about ${money(Math.abs(average))} each time, if the model is right.`);
    }
    $("calc-result").replaceChildren(
      el("dl", {}, figure("Return if it wins", money(total)), figure("Profit", money(profit))),
      el("p", { class: "note" }, lines.join(" ")));
  }

  function setupCalculator() {
    for (const id of ["calc-stake", "calc-odds"]) $(id).addEventListener("input", renderEstimate);
    $("calc-bet").addEventListener("change", (e) => chooseBet(e.target.value));
    $("calculator").addEventListener("submit", (e) => e.preventDefault());
  }

  /* ---------- the four sets ---------- */

  // One group of sets per competition. The team filter does not change them.
  function renderBets() {
    // Cup knockout rounds have too few games for the sets, so only the league phase is used.
    const analyses = chosenAnalyses()
      .map((a) => ({ ...a, fixtures: a.competition.type === "CUP" ? a.fixtures.filter((f) => f.match.stage === "LEAGUE_STAGE") : a.fixtures }))
      .filter((a) => a.competition.type !== "CUP" || a.fixtures.length);
    const groups = []; // what the calculator can choose from
    if (!analyses.length) {
      fillCalculator(groups);
      $("bet-list").replaceChildren(el("p", { class: "empty" }, "Suggested bets cover country leagues and the league phase of the Champions League. There are no league phase games left."));
      return;
    }
    $("bet-list").replaceChildren(...analyses.flatMap(({ competition, fixtures }) => {
      const matchday = Number(state.matchday) || bets.nextMatchday(fixtures);
      if (!matchday) return [el("p", { class: "empty" }, `${competition.name}: no upcoming games with odds.`)];
      const { games, sets } = bets.betSets(fixtures, matchday);
      groups.push({ code: competition.code, name: competition.name, sets });
      // Say so when matchdays with only a few games left were passed over.
      const start = fixtures.findIndex((f) => f.match.matchday === matchday);
      const skipped = Number(state.matchday) ? []
        : [...new Set(fixtures.slice(0, start).map((f) => f.match.matchday))].filter(Boolean).sort((a, b) => a - b);
      const skippedNote = skipped.length
        ? ` Matchday ${skipped.join(" and ")} ${skipped.length > 1 ? "have" : "has"} too few games left for all four sets.` : "";
      return [
        el("h3", { class: "bet-matchday" }, leagueName(competition.code, `${competition.name}, matchday ${matchday}`)),
        el("p", { class: "note" }, `Chosen from ${games} ${games === 1 ? "game" : "games"} still to be played.${skippedNote} Select a bet to see its game.`),
        ...(competition.type === "CUP" ? [el("p", { class: "caution" }, `Be careful with these. The odds are not proven for the ${competition.name}: too few past games could be checked, and they ignore that some leagues are stronger than others.`)] : []),
        el("div", { class: "bet-sets" }, ...sets.map((set) => betSet(set, sets, `${competition.code}/${set.key}`))),
      ];
    }));
    fillCalculator(groups);
  }

  /* ---------- fixture list ---------- */
  const chosenLeagues = () =>
    [...state.leagues].filter(([code]) => state.league === "all" || code === state.league).map(([, league]) => league);
  const chosenAnalyses = () => chosenLeagues().filter((l) => l.analysis).map((l) => l.analysis);
  const leagueFixtures = () =>
    chosenAnalyses().flatMap((a) => a.fixtures).sort((a, b) => Date.parse(a.match.utcDate) - Date.parse(b.match.utcDate));

  function visibleFixtures() {
    const fixtures = leagueFixtures();
    // Counted for each competition, so one that plays later is not left out of "All leagues".
    const windowEnds = new Map();
    for (const { competition: { code }, match } of fixtures) {
      if (!windowEnds.has(code)) windowEnds.set(code, Date.parse(match.utcDate) + NEXT_GAMES_WINDOW);
    }
    const inPeriod = ({ competition, match }) =>
      state.matchday === "all" ||
      (state.matchday === "next" ? Date.parse(match.utcDate) < windowEnds.get(competition.code) : match.matchday === Number(state.matchday));
    return fixtures.filter((fixture) => inPeriod(fixture)).filter(({ match }) =>
      (state.team === "all" || [match.homeTeam.id, match.awayTeam.id].includes(Number(state.team))));
  }

  function fixtureButton({ competition, match, prediction }) {
    const showLeague = state.league === "all";
    const time = showLeague ? `${kickoffTime(match)}, ${competition.name}` : kickoffTime(match);
    const outcomes = prediction ? [prediction.home, prediction.draw, prediction.away] : [];
    const best = Math.max(...outcomes);
    const button = el("button", {
      type: "button", class: "fixture", "data-id": match.id,
      "aria-current": String(match.id === state.selectedId),
      "aria-label": `${match.homeTeam.name} v ${match.awayTeam.name}, ${time}. ` +
        (prediction ? `Home ${odds(outcomes[0])}, draw ${odds(outcomes[1])}, away ${odds(outcomes[2])}` : "No odds, too few results"),
    },
      el("span", { class: "teams" },
        teamName(match.homeTeam),
        teamName(match.awayTeam),
        el("span", { class: "time" }, kickoffTime(match), ...(showLeague ? [leagueName(competition.code, competition.name)] : []))),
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
    if (isNarrow()) showMatchPanel();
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
      el("h3", {}, teamName(team)),
      table(["Date", "Opponent", "Score", "Result"], [...games].reverse().map((g) =>
        [formatDate(g.date), teamName(g.opponent, `${g.opponent.name} (${g.atHome ? "H" : "A"})`), `${g.scored}-${g.conceded}`, g.result])));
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
    const back = el("button", { type: "button", class: "back" }, "‹ All games");
    back.addEventListener("click", () => scrollTo({ top: 0 }));
    const heading = [
      back,
      el("h2", { id: "match-title" }, teamName(home.team), " v ", teamName(away.team)),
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
      el("div", { class: "match-top" }, ...heading, ...outcomeBlock(fixture)),
      el("div", { class: "block pair" }, ...sides.map(({ profile, color }, i) =>
        el("div", {},
          el("h3", {}, teamName(profile.team, `${profile.team.name}, goals in each game`)),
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
    const isCup = analysis.competition.type === "CUP";
    const games = standings.tableGames(analysis.competition, matches);
    const rows = standings.leagueTable(games);
    const played = rows.reduce((total, r) => total + r.played, 0) / 2;
    return el("div", { class: "league-table" },
      ...(showName ? [el("h3", {}, leagueName(analysis.competition.code, name))] : []),
      el("p", { class: "note" }, `${showName ? "" : `${analysis.competition.name}. `}${played} of ${games.length} ${isCup ? "league phase " : ""}games played. Teams level on points are ordered by goal difference, then goals scored.` +
        (isCup ? " The top 8 go straight to the round of 16, and teams 9 to 24 play for the other places." : "")),
      el("div", { class: "scroll" }, table(
        ["#", "Team", "Points", "Played", "Won", "Drawn", "Lost", "For", "Against", "Difference", "Last 5, latest on the right"],
        rows.map((r) => [
          String(r.position), teamLink(r.team), el("span", { class: "points" }, String(r.points)), String(r.played), String(r.wins), String(r.draws), String(r.losses),
          String(r.scored), String(r.conceded), r.difference > 0 ? `+${r.difference}` : String(r.difference), formStrip(r.recent),
        ]))));
  }

  function renderTable() {
    const leagues = chosenLeagues().filter((l) => l.analysis && standings.tableGames(l.analysis.competition, l.matches).length);
    $("league-table").replaceChildren(...(leagues.length
      ? leagues.map((l) => leagueTable(l, leagues.length > 1))
      : [el("p", { class: "empty" }, "There is no table for this competition.")]));
  }

  /* ---------- all teams ---------- */
  function teamsTable({ profiles }) {
    const ranked = [...profiles].sort((a, b) =>
      b.points - a.points || (b.scored - b.conceded) - (a.scored - a.conceded));
    return el("div", { class: "scroll" }, table(
      ["Team", "Form, latest on the right", "Points", "Scored", "Conceded", "Attack", "Defence"],
      ranked.map((p) => [
        teamLink(p.team),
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
        el("summary", {}, leagueName(a.competition.code, a.competition.name)), teamsTable(a))));
  }

  function renderFiltered() {
    const fixtures = visibleFixtures();
    if (!fixtures.some((f) => f.match.id === state.selectedId)) {
      // Open on a game with odds when there is one.
      state.selectedId = (fixtures.find((f) => f.prediction) || fixtures[0])?.match.id ?? null;
    }
    renderFixtures(fixtures);
    renderMatch();
  }

  // The arrows beside the matchday menu. From "Next games" they start at the matchday being shown.
  function setSteps() {
    const days = [...$("filter-matchday").options].map((o) => Number(o.value)).filter(Boolean);
    const current = Number(state.matchday) || bets.nextMatchday(leagueFixtures());
    document.querySelectorAll("[data-step]").forEach((b) => {
      const day = days[days.indexOf(current) + Number(b.dataset.step)];
      b.dataset.day = day ?? "";
      b.disabled = !day || !days.includes(current);
    });
  }

  // Only the page being shown is drawn; charts need a measurable width.
  function renderView() {
    document.querySelectorAll("[data-view]").forEach((s) => { s.hidden = s.dataset.view !== state.view; });
    const filters = [...document.querySelectorAll(".filters [data-for]")];
    for (const f of filters) f.hidden = !f.dataset.for.split(" ").includes(state.view);
    document.querySelector(".filters").hidden = $("league").hidden && filters.every((f) => f.hidden);
    document.querySelectorAll(".views a").forEach((a) => {
      if (a.hash === `#${state.view}`) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    document.title = `${TITLES[state.view]} | Bet Analyst`;
    charts.hideTip();
    if (!chosenAnalyses().length) return;
    setSteps();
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
    document.querySelector(".filters").addEventListener("submit", (e) => e.preventDefault());
    addEventListener("hashchange", () => {
      changeView(afterChange);
      afterChange = null;
    });
    document.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => {
      state.matchday = b.dataset.day;
      fillFilters();
      renderView();
    }));
    $("demo-flag").hidden = !data.isDemo;
  }

  // One button per league, plus one for all of them.
  function showChosenLeague() {
    for (const button of $("league").children) {
      const chosen = button.dataset.code === state.league;
      button.setAttribute("aria-pressed", String(chosen));
      // On a phone the row is wider than the screen: slide the chosen one to the middle.
      if (chosen) $("league").scrollLeft = button.offsetLeft - ($("league").clientWidth - button.offsetWidth) / 2;
    }
  }

  function fillLeagues(leagues) {
    const button = (code, label, ...content) => {
      const node = el("button", { type: "button", "data-code": code, "aria-label": label, title: label }, ...content);
      node.addEventListener("click", () => {
        if (state.league === code) return;
        // Matchday numbers do not carry over from one league to another.
        Object.assign(state, { league: code, matchday: state.matchday === "all" ? "all" : "next" });
        showChosenLeague();
        renderAll();
      });
      return node;
    };
    $("league").replaceChildren(
      ...leagues.map((l) => button(l.code, l.country ? `${l.name}, ${l.country}` : l.name, leagueName(l.code, l.name))),
      button("all", "All leagues", "All leagues"));
  }

  function setupTheme() {
    const apply = (theme) => {
      document.documentElement.dataset.theme = theme;
      const label = theme === "dark" ? "Use the light theme" : "Use the dark theme";
      $("theme-toggle").setAttribute("aria-label", label);
      $("theme-toggle").title = label;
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
    renderLive();
    const ready = chosenAnalyses().length > 0;
    $("results").hidden = !ready; // shown before rendering: charts need a measurable width
    for (const key of ["matchday", "team"]) $(`filter-${key}`).disabled = !ready;
    if (ready) fillFilters();
    renderView();
  }

  async function loadLeague(code, name) {
    let delay = REFRESH_DELAY;
    let unchanged = false;
    try {
      const league = await data.getMatches(code);
      const analysis = model.analyse(league);
      // Upcoming games are part of this, because a game leaves the list at kick-off.
      const content = JSON.stringify([league.matches, league.history, league.pending, analysis.fixtures.map((f) => f.match.id)]);
      unchanged = state.leagues.get(code)?.content === content;
      state.leagues.set(code, {
        name, analysis, content, matches: league.matches,
        updatedAt: league.updatedAt, pending: league.pending, notice: league.notice,
      });
      if (!league.pending) delay = live.refreshDelay(league.matches);
    } catch (error) {
      console.error(error);
      // A failed refresh keeps the results that are already on the page.
      const previous = state.leagues.get(code);
      state.leagues.set(code, previous?.analysis
        ? { ...previous, pending: false, notice: error.message }
        : { name, error: `${error.message} This page keeps trying by itself.` });
      delay = previous?.analysis ? live.refreshDelay(previous.matches) : RETRY_DELAY;
    }
    if (!data.isDemo) setTimeout(() => loadLeague(code, name), delay);
    if (state.league !== "all" && state.league !== code) return;
    if (unchanged) {
      // Leave the page alone, so an open menu or a scrolled table is not reset.
      renderStatus();
      renderLive();
    } else renderAll();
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
    const { code, name, country } = leagues[0];
    if (single) $("league-name").replaceChildren(leagueName(code, country ? `${name}, ${country}` : name));
    else fillLeagues(leagues);
    $("league").hidden = single;
    state.league = code;

    for (const { code, name } of leagues) state.leagues.set(code, { name, loading: true });
    renderAll();
    showChosenLeague();
    for (const { code, name } of leagues) loadLeague(code, name);
  }

  setupTheme();
  setupFilters();
  setupCalculator();
  setupResize();
  start();
})();
