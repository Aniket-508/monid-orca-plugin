import { assert, test } from "orca/testing";

import { estimate, inferUnits, money } from "../lib/monid/estimate";

const usd = (value: number) => ({ value, currency: "USD" });
const PER_CALL = { type: "PER_CALL", amount: usd(0.00015) };
const PER_RESULT = { type: "PER_RESULT", amount: usd(0.003) };
const MATRIX = {
  type: "PER_UNIT_MATRIX",
  amount: usd(0.09),
  selectors: [{ label: "Model", key: "ai_model", in: "body" }],
  variants: [
    { when: { ai_model: "small" }, price: { type: "PER_CALL", amount: usd(0.09) } },
    { when: { ai_model: "large" }, price: { type: "PER_CALL", amount: usd(0.27) } },
  ],
};

test("per call is exact", () => {
  const est = estimate(PER_CALL, {});
  assert.deepEqual([est.min, est.max, est.exact], [0.00015, 0.00015, true]);
});

test("per result multiplies the limit by the number of queries", () => {
  assert.equal(estimate(PER_RESULT, { body: { query: "pizza", max_results: 5 } }).max, 0.015);
  assert.equal(estimate(PER_RESULT, { body: { searchTerms: ["a", "b", "c"], maxItems: 10 } }).units, 30);
  assert.equal(estimate(PER_RESULT, { body: { maxItems: 10 } }, 40).units, 40);
  const open = estimate(PER_RESULT, { body: { query: "pizza" } });
  assert.deepEqual([open.min, open.max], [null, null]);
});

test("per result adds the flat fee", () => {
  const est = estimate({ type: "PER_RESULT", amount: usd(0.00384), flatFee: usd(0.00006) }, { body: { limit: 10 } });
  assert.equal(est.min, 0.00006);
  assert.equal(est.max, 0.03846);
  assert.match(est.basis, /plus \$0\.00006 per call/);
});

test("a matrix picks the variant the input selects, else gives a range or the default", () => {
  const large = estimate(MATRIX, { body: { ai_model: "large" } });
  assert.deepEqual([large.max, large.exact], [0.27, true]);
  assert.match(large.basis, /Model: large/);
  const range = estimate(MATRIX, { body: { prompt: "x" } });
  assert.deepEqual([range.min, range.max, range.exact], [0.09, 0.27, false]);
  const withDefault = { ...MATRIX, variants: [...MATRIX.variants, { when: { ai_model: false }, price: { type: "PER_CALL", amount: usd(0.09) } }] };
  const def = estimate(withDefault, { body: { prompt: "x" } });
  assert.deepEqual([def.min, def.max, def.exact], [0.09, 0.09, true]);
  assert.match(def.basis, /Model: default/);
});

test("per second video is priced from its duration", () => {
  const matrix = {
    type: "PER_UNIT_MATRIX",
    amount: usd(0.1),
    selectors: [{ label: "Resolution", key: "resolution", in: "body" }],
    variants: [{ when: { resolution: "720p" }, price: { type: "PER_UNIT", amount: usd(0.1), per: 1, unit: "second" } }],
  };
  const est = estimate(matrix, { body: { resolution: "720p", duration: 5 } });
  assert.deepEqual([est.min, est.max], [0.5, 0.5]);
  assert.equal(estimate(matrix, { body: { resolution: "720p" } }).max, null);
});

test("token-priced and tiered tools have no ceiling", () => {
  const tokens = {
    type: "TIERED",
    amount: usd(0.03),
    default: { type: "PER_UNIT", amount: usd(0.03), per: 1000, unit: "token" },
    tiers: [{ label: "Input tokens", selector: { key: "usage.input", in: "output" }, price: { type: "PER_UNIT", amount: usd(0.005), per: 1000, unit: "token" } }],
  };
  const est = estimate(tokens, { body: { prompt: "x" } });
  assert.deepEqual([est.min, est.max, est.exact], [null, null, false]);
  assert.match(est.basis, /per 1,000 tokens/);
  const tiered = estimate(
    { type: "TIERED", amount: usd(0.001), default: { type: "PER_CALL", amount: usd(0.001) }, tiers: [{ label: "Crawled page", price: { type: "PER_CALL", amount: usd(0.001) } }] },
    {},
  );
  assert.deepEqual([tiered.min, tiered.max, tiered.exact], [0.001, null, false]);
});

test("a tier chosen by the input is the price", () => {
  const price = {
    type: "TIERED",
    amount: usd(0),
    tiers: [
      { label: "small", when: { model: "small" }, price: { type: "PER_CALL", amount: usd(0.05) } },
      { label: "large", when: { model: "large" }, price: { type: "PER_CALL", amount: usd(0.15) } },
    ],
  };
  const est = estimate(price, { body: { model: "large" } });
  assert.deepEqual([est.min, est.max], [0.15, 0.15]);
});

test("unknown prices are never exact, and booleans are not limits", () => {
  const est = estimate({ type: "SOMETHING_NEW", amount: usd(0.5) }, {});
  assert.deepEqual([est.min, est.max, est.exact], [0.5, null, false]);
  assert.equal(estimate(null, {}).exact, false);
  assert.equal(inferUnits({ body: { limit: true } }), null);
});

test("money reads like a price", () => {
  assert.deepEqual([money(0), money(0.00015), money(0.5), money(1234.5)], ["$0", "$0.00015", "$0.50", "$1,234.50"]);
});
