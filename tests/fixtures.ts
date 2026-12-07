// Shared test data: a quote as the worker stores it.
import type { JsonValue } from "orca";

import type { Quote } from "../shared/contracts";

export function quote(over: Partial<Quote> = {}): Quote {
  return {
    id: "q_aaaaaaaaaaaa",
    createdAt: 1_000_000,
    provider: "apify",
    providerName: "Apify",
    endpoint: "/apidojo/tweet-scraper",
    description: "",
    method: "POST",
    docUrl: null,
    input: { body: { searchTerms: ["ai"], maxItems: 10 } },
    price: null,
    estimate: { type: "PER_RESULT", min: 0, max: 0.05, exact: false, basis: "$0.005 per result, up to 10 results", currency: "USD", notes: [] },
    metrics: null,
    balanceAtQuote: 10,
    state: "open",
    runId: null,
    sessionId: "term-1",
    ...over,
  };
}

export const RUN_COMMAND = `monid run -p apify -e /apidojo/tweet-scraper -i '{"searchTerms":["ai"],"maxItems":10}' -o out.json`;

/** Worker storage holding these quotes, as `mockHost({ storage })` takes it. */
export function storedBook(...quotes: Quote[]): Record<string, JsonValue> {
  return { book: { quotes: Object.fromEntries(quotes.map((q) => [q.id, q])), allowances: {}, plans: {} } } as unknown as Record<string, JsonValue>;
}
