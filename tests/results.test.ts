import { assert, test } from "orca/testing";

import { view } from "../lib/monid/results";
import { optionsFor } from "../lib/monid/studio";
import { planTotal } from "../lib/monid/plans";
import { quote } from "./fixtures";

test("places, media, tables and facts are told apart", () => {
  const places = view({ places: [{ title: "Menya", address: "Kyoto", rating: 4.6, gps_coordinates: { latitude: 35.0, longitude: 135.7 } }] });
  assert.equal(places.kind, "places");
  assert.equal(places.kind === "places" ? places.items[0].lat : null, 35);
  const media = view({ images: [{ url: "https://cdn.example/a.png" }], seed: 1 });
  assert.deepEqual(media, { kind: "media", media: [{ url: "https://cdn.example/a.png", video: false }], total: 1 });
  const table = view({ rows: [{ symbol: "AAPL", close: 1 }, { symbol: "MSFT", close: 2 }] });
  assert.equal(table.kind, "table");
  assert.deepEqual(table.kind === "table" ? table.rows : null, [["AAPL", "1"], ["MSFT", "2"]]);
  assert.deepEqual(view({ answer: "42" }), { kind: "facts", facts: [["answer", "42"]], total: 0 });
  // Only https links are kept.
  const unsafe = view({ items: [{ title: "x", url: "javascript:alert(1)", text: "y" }] });
  assert.equal(unsafe.kind !== "media" && unsafe.kind !== "facts" ? unsafe.items[0].url : "", undefined);
});

test("studio offers one option per priced model, filling required fields", () => {
  const options = optionsFor({
    provider: "fal",
    providerName: "fal",
    endpoint: "/flux",
    input: { body: { properties: { prompt: { type: "string" }, size: { enum: ["512", "1024x1024"] }, model: { type: "string" } }, required: ["prompt", "size"] } },
    price: {
      type: "PER_UNIT_MATRIX",
      selectors: [{ key: "model", in: "body" }],
      variants: [
        { when: { model: "dev" }, price: { type: "PER_CALL", amount: { value: 0.025 } } },
        { when: { model: "pro" }, price: { type: "PER_CALL", amount: { value: 0.05 } } },
      ],
    },
  });
  assert.deepEqual(options.map((o) => [o.label, o.fixed, o.estimate.max]), [
    ["dev", { size: "1024x1024", model: "dev" }, 0.025],
    ["pro", { size: "1024x1024", model: "pro" }, 0.05],
  ]);
  assert.deepEqual(optionsFor({ provider: "x", endpoint: "/y", input: { body: { properties: { prompt: { type: "string" }, seed: { type: "integer" } }, required: ["seed"] } } }), []);
});

test("a plan's total is exact only when every step is", () => {
  const a = quote({ estimate: { ...quote().estimate, min: 0.01, max: 0.01, exact: true } });
  const b = quote({ estimate: { ...quote().estimate, min: 0, max: null, exact: false } });
  assert.deepEqual(planTotal([a, a]), { min: 0.02, max: 0.02, exact: true });
  assert.deepEqual(planTotal([a, b]), { min: 0.01, max: null, exact: false });
});
