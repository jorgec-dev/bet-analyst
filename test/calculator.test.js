const test = require("node:test");
const assert = require("node:assert/strict");
global.window = global;
require("../js/calculator.js");
const { parseAmount, estimate } = global.BetAnalyst.calculator;

test("reads amounts with a point or a comma and rejects the rest", () => {
  assert.deepEqual(["10", " 2.50 ", "2,50", ".5", "0"].map(parseAmount), [10, 2.5, 2.5, 0.5, 0]);
  assert.deepEqual(["", "abc", "-5", "1e5", "1.000,50", "1 000", "."].map(parseAmount), Array(7).fill(null));
});

test("works out the return, profit and average result", () => {
  assert.deepEqual(estimate({ stake: 10, odds: 2.5, chance: 0.5 }), { total: 25, profit: 15, average: 2.5 });
  assert.equal(estimate({ stake: 10, odds: 2, chance: 0.5 }).average, 0); // fair odds break even
  assert.equal(estimate({ stake: 10, odds: 2 }).average, null);
});
