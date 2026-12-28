# Bet Analyst

A local dashboard that estimates the odds of upcoming football (soccer) games from each team's
last 15 results. It covers the Primeira Liga, La Liga, the Premier League, Serie A and the Champions
League, and opens on the Primeira Liga.

Matches come from [football-data.org](https://www.football-data.org/) and are stored in a SQLite
database on your computer.

> The odds are statistical estimates, not betting advice. They have not been compared with
> bookmaker odds, and the model knows nothing about injuries, suspensions or line-ups.

## What it shows

The page has four tabs: Games, Suggested bets, League table and Team form. Select a suggested bet to
open its game, or a team in either table to see its upcoming games. The arrows beside the matchday
menu move one matchday at a time.

- **Live now,** above every tab: the score of each game being played, updated every minute. When
  nothing is on, it shows the next game. Scores are delayed on football-data.org's free plan.
- **Suggested bets:** six sets for each league's matchday, and ten sets over all leagues under
  **Combined**.
- **Return calculator,** below the suggested bets: type a stake and the bookmaker's odds to see the
  return and profit, and what the bet would gain or lose on average if the model is right.
- **Upcoming games** with fair odds for a home win (1), draw (X) and away win (2), filtered by
  matchday or team. The nearest games come first, with a button to show more. Fair odds are 1 divided
  by the chance, with no bookmaker margin.
- **Each game in detail:** win, draw and loss chances, expected goals, correct scores, over/under
  goals, both teams to score and double chance.
- **Recent form:** goals in each of the last 15 games, points collected, and the two teams side
  by side.
- **League table** for the current season, worked out from the stored results: games won, drawn and
  lost, goals, points and the last five results. Teams level on points are ordered by goal
  difference, then goals scored, as on football-data.org.
- **Team form:** all teams ranked by points from their last 15 games, with attack and defence ratings.
  Wins are green, draws yellow and losses red.

## Get started

You need [Node.js](https://nodejs.org/) 22.13 or newer. There are no packages to install.

1. Get a free API key from [football-data.org](https://www.football-data.org/client/register).
2. In the project folder, copy the example settings file:

   ```
   cp .env.example .env
   ```

3. Open `.env` and paste your key after `FOOTBALL_DATA_API_KEY=`.
4. Start the server, then open <http://localhost:3000>:

   ```
   npm start
   ```

The first start downloads four seasons and creates the database.

To look around without a key, open <http://localhost:3000/?demo>. It uses invented teams and results.

### Commands

| Command | What it does |
|---|---|
| `npm start` | Starts the page at <http://localhost:3000> |
| `npm test` | Runs the automated tests |
| `npm run backtest` | Replays finished Primeira Liga games and scores the model's odds and suggested bets |
| `npm run backtest -- PL` | The same for another country league: `PD`, `PL` or `SA` |
| `npm run backtest -- COMBINED` | Replays the combined bets of all four country leagues |

### Settings

These go in `.env`. Restart the server after changing them.

| Setting | Default | Meaning |
|---|---|---|
| `FOOTBALL_DATA_API_KEY` | none | Your football-data.org key |
| `PORT` | 3000 | Port the page runs on |
| `FOOTBALL_DATA_REQUESTS_PER_MINUTE` | 10 | Your plan's request limit; 10 is the free plan |

Git ignores `.env`, and the key is never sent to the browser. Do not put it in any other file.

## How the odds are worked out

1. **Last 15 games.** Only finished league games count. If a team has fewer than 15 this season, last
   season's games are added, then its games from other leagues. If either team still has fewer than
   15, the game gets no odds.
2. **Ratings.** Goals scored and conceded are compared with the league average, giving each team an
   attack and a defence rating.
3. **Expected goals.** The ratings are combined with the league's average home and away goals.
4. **Chances.** A Poisson distribution turns expected goals into the chance of every score, and those
   add up to the odds shown.

Three corrections are applied because they scored better on seasons they were not tuned on: ratings
are pulled toward average, total goals are pulled further, and 0-0 and 1-1 get extra weight. Their
settings are at the top of `js/model.js`. Adjusting for opponent strength, rating home and away
games separately and favouring recent games were tried and did not help.

## How the bets are chosen

Each league gets six sets per matchday:

| Set | What it is |
|---|---|
| Best single bet | The likeliest result of the matchday |
| Two best bets combined | The two likeliest; both must win |
| Five best bets combined | The five likeliest; all must win |
| High risk, high return | Two results the model gives 40% or less; both must win |
| Goals by three teams | The three teams likeliest to score at least 1, 2 or 3 goals; all must win |
| Safe bet, three teams | The three teams least likely to lose; each must win or draw |

**Combined** picks from all leagues together and has ten sets: the first four and the safe bet above, plus:

| Set | What it is |
|---|---|
| Three best bets combined | The three likeliest results |
| Ten best bets combined | The ten likeliest results |
| High risk, ten bets | Ten results the model gives 40% or less. It almost never wins |
| Goals by the top teams | One goals bet for each of the top three teams of every league table |
| Safe bet, ten teams | The ten teams least likely to lose; each must win or draw |

- Sets of best bets use a win or a "win or draw" (double chance), with fair odds of at least 1.30.
  Shorter odds pay almost nothing.
- Safe bets have no lowest odds, because safety comes first, so they pay the least.
- High-risk sets use a home win, draw or away win, with fair odds of at least 2.50 each.
- Goals bets use the likeliest number of goals for a team with fair odds of at least 1.30.
- A set never has two bets on the same game, because those depend on each other. The exception is
  two top teams playing each other, and their joint chance is worked out from the score chances.
- Combined uses each team's next game in the week from the next kick-off, because matchday numbers
  differ between leagues. Teams without a game that week are left out.
- In Suggested bets, with "Upcoming games" selected, the page uses the first matchday with at least five games left to play.
  Choose a matchday in the Suggested bets tab to see its bets. Games already started are not used.

"Best" means likeliest to win, not best value. The project has no bookmaker prices, so compare them
yourself: by the model's numbers, a bet is only worth it if the bookmaker pays more than the fair odds.

The rules are in `js/bets.js`. The Champions League gets the same sets during its league phase only.

## How accurate is it?

`npm run backtest` predicts each finished game using only the results known before kick-off. On games
from August 2024 to December 2026:

| League | Games | Right result picked | Always picking the home team |
|---|---|---|---|
| Primeira Liga | 650 | 54.5% | 41.5% |
| La Liga | 805 | 51.2% | 45.6% |
| Premier League | 803 | 47.7% | 40.3% |
| Serie A | 792 | 51.1% | 39.8% |

In all four leagues the home, draw and away chances are clearly better than using league averages.
So are the chances of one team scoring at least 1, 2 or 3 goals, which the goals sets use. Other goals
markets are weaker: over 2.5 goals is clearly better than the average only in La Liga, and both teams
to score in none.

The suggested bets, replayed over each league's past matchdays. Each cell shows the sets won, then the
number the model expected:

| Set | Primeira Liga (83) | La Liga (93) | Premier League (93) | Serie A (92) |
|---|---|---|---|---|
| Best single bet | 65 / 61.6 | 65 / 69.3 | 69 / 69.5 | 68 / 68.6 |
| Two best bets combined | 50 / 44.2 | 47 / 50.1 | 48 / 50.5 | 51 / 49.9 |
| Five best bets combined | 14 / 12.3 | 10 / 15.2 | 15 / 15.7 | 13 / 15.6 |
| High risk, high return | 6 / 10.2 | 6 / 11.8 | 10 / 11.6 | 11 / 11.8 |
| Goals by three teams | 36 / 32.4 | 38 / 36.4 | 32 / 37.2 | 43 / 36.5 |
| Safe bet, three teams | 62 / 57.8 | 53 / 59.4 | 53 / 56.4 | 60 / 59.0 |

Each result is within normal luck for its league. Added together, though, the high-risk pair won 33
times against 45 expected, so its chances are probably a little too high.

The combined sets, replayed week by week over the four country leagues:

| Set | Won | Expected by the model |
|---|---|---|
| Best single bet | 74 of 95 | 72.3 |
| Two best bets combined | 55 of 95 | 54.4 |
| Three best bets combined | 37 of 95 | 40.5 |
| Five best bets combined | 21 of 95 | 21.8 |
| Ten best bets combined | 2 of 93 | 4.0 |
| High risk, high return | 14 of 95 | 14.1 |
| High risk, ten bets | 0 of 93 | 0.0 |
| Goals by the top teams | 5 of 92 | 3.5 |
| Safe bet, three teams | 75 of 95 | 75.7 |
| Safe bet, ten teams | 15 of 93 | 24.7 |

All but one are within normal luck. The ten-team safe bet won clearly less often than expected: small
errors in each chance add up over ten bets, so treat its chance as too high. None of this shows that the
bets make a profit: bookmaker prices include a margin and were not part of the test.

The model's settings and the betting rules were chosen on the Primeira Liga seasons and are used
unchanged in the other leagues, so expect new Primeira Liga games to go slightly worse.
Run the backtest after any change to the model, and keep the change only if it scores better.

## The database

Everything downloaded is kept in `data/bet-analyst.db`: competitions, teams, and matches with
half-time and full-time scores. Ratings and odds are worked out from the matches each time, so they
are not stored.

The server contacts football-data.org only when it needs to:

- **Finished seasons** are downloaded once.
- **The current season** is refreshed only while the page is open: every minute during games, at most
  every 10 minutes when a result is late, and otherwise once a day.
- **If the site cannot be reached,** the page shows the stored matches and says so.

**Team and league icons** are downloaded the first time they are needed and kept in `data/crests/`,
one file each. They are checked for a new version about once a season. If a team's is missing, the page
shows its three letters. These logos are usually trademarks, so keep them out of git.

Nothing in `data/` is in git. To back up the database, stop the server and copy the file. If you delete it, the
next start downloads the current season and the three before it again.

## Leagues

To add or remove a league, edit `ENABLED` near the top of `server.js` and restart. The page opens on
the first one:

```js
const ENABLED = ["PPL", "PD", "PL", "SA", "CL"];
```

| Code | Competition | Free plan |
|---|---|---|
| `PPL` | Primeira Liga, Portugal | Yes |
| `PD` | La Liga, Spain | Yes |
| `PL` | Premier League, England | Yes |
| `SA` | Serie A, Italy | Yes |
| `CL` | Champions League | Yes |
| `EL` | Europa League | No, needs a paid plan |

The buttons at the top of the page choose the league.

- **The Champions League odds are not proven.** Only 28 of this season's first 108 games could be
  replayed, and the odds were barely better than fixed average chances. The page warns about this beside its suggested bets.
- The Champions League has a table and suggested bets for its league phase, not for the knockout rounds.
- For the Champions League and Europa League, a team's last 15 games include its own league. The odds
  do not account for some leagues being stronger than others.
- Collecting older games for European teams can take a few minutes on the free plan. The page fills
  in the missing odds as they arrive.
- Some Champions League games never get odds on the free plan. It leaves out the home leagues of clubs
  such as Galatasaray, Club Brugge and Slavia Praha, so fewer than 15 of their games are available. In
  December 2026 this affected 11 clubs and 21 of the 36 games left with both teams known.

## Project structure

| Path | Purpose |
|---|---|
| `server.js` | Serves the page and its matches; `ENABLED` sets the leagues |
| `lib/api.js` | Calls football-data.org within the request limit |
| `lib/matches.js` | Decides when to refresh and collects each team's games |
| `lib/crests.js` | Downloads and keeps the team and league icons |
| `lib/store.js` | The database; all SQL is here |
| `index.html`, `css/` | The page and its styles |
| `js/app.js` | Navigation, filters and page rendering |
| `js/model.js` | The prediction model |
| `js/bets.js` | Picks the sets of bets |
| `js/calculator.js` | Works out what a bet returns |
| `js/live.js` | Finds the games being played now and when to refresh |
| `js/standings.js` | Works out the league table |
| `js/charts.js` | Charts and tooltips |
| `js/data.js`, `js/dummy-data.js` | Loads matches from the server; invented data for `?demo` |
| `scripts/backtest.js` | Scores the model and the suggested bets on finished games |
| `test/` | Automated tests |

## Troubleshooting

| Problem | What to do |
|---|---|
| "No API key yet" | Check that `.env` is next to `server.js` and not named `.env.txt`, then restart the server |
| "Port 3000 is in use" | The server may already be running. Stop it, or set another `PORT` in `.env` |
| "request limit is reached" | Wait the number of seconds shown, then reload |
| "Your football-data.org plan does not include this data" | That competition needs a paid plan |
| `npm start` fails mentioning `node:sqlite` | Update Node.js to 22.13 or newer |
