/* What a bet pays back. Odds are decimal, so they include the stake. No DOM access here. */
window.BetAnalyst = window.BetAnalyst || {};

BetAnalyst.calculator = (() => {
  // "2.50" and "2,50" are both 2.5. Anything that is not a plain number is null.
  function parseAmount(text) {
    const clean = text.trim().replace(",", ".");
    return /^(\d+\.?\d*|\.\d+)$/.test(clean) ? Number(clean) : null;
  }

  // average is the result per bet over many bets, if the chance is right.
  function estimate({ stake, odds, chance = null }) {
    const total = stake * odds;
    return { total, profit: total - stake, average: chance === null ? null : total * chance - stake };
  }

  return { parseAmount, estimate };
})();
