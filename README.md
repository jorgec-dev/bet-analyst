# bet-analyst
A small project to perform analysis and forecast soccer bets

## Run it
Needs Node.js 20.12 or newer. There are no packages to install.

1. Get a free API key at https://www.football-data.org/client/register
2. Copy `.env.example` to `.env` and paste the key after `FOOTBALL_DATA_API_KEY=`
3. Run `npm start` and open http://localhost:3000

To see the page with invented data and no key, open http://localhost:3000/?demo
(or `index.html?demo` straight from disk).

Run the tests with `npm test`.

## Leagues
Primeira Liga (Portugal), La Liga (Spain), Premier League (England), Serie A (Italy),
Champions League and Europa League. The page shows them all together or one at a time.
To change them, edit `COMPETITIONS` in `server.js` and the league list in `index.html`.

The Europa League is not in football-data.org's free plan, so it needs a paid key.
If yours allows more than 10 requests a minute, raise `FOOTBALL_DATA_REQUESTS_PER_MINUTE` in `.env`.

## How it fits together
- `server.js` serves the page and calls football-data.org. The key stays here and is never sent to the browser.
- `js/data.js` loads matches from the server, `js/model.js` works out the odds,
  `js/charts.js` draws the charts and `js/app.js` renders the page.

Odds use each team's last 15 finished games:
- In a league, only league games count. If this season has fewer than 15, the server adds
  last season's games, then the team's games from other leagues.
- In the Champions League and Europa League, games from that competition and from the
  team's own league count. Differences in strength between leagues are not adjusted for.

Collecting older games can take a few minutes because of the request limit. The page
shows what it has and fills in the rest.
A game gets no odds if either team still has fewer than 15.
