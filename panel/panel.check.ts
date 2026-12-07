// `orca plugin check` renders the panel once per scenario, with the worker on a fresh host. The CLI
// path points nowhere so no scenario reaches Monid.
import { defineCheck } from "orca/testing";

const now = Date.now();
const estimate = { type: "PER_RESULT", min: 0, max: 0.004, exact: false, basis: "$0.0004 per result, up to 10 results", currency: "USD", notes: [] };
const quote = {
  id: "q_0123456789ab",
  createdAt: now - 60_000,
  provider: "apify",
  providerName: "Apify",
  endpoint: "/apidojo/tweet-scraper",
  description: "Scrape tweets by search term.",
  method: "POST",
  docUrl: null,
  input: { body: { searchTerms: ["ai agents"], maxItems: 10 } },
  price: null,
  estimate,
  metrics: { status: "healthy", runTimeMs: { p50: 4400 } },
  balanceAtQuote: 12.5,
  state: "open",
  runId: null,
  sessionId: "term-1",
};
const step2 = {
  ...quote,
  id: "q_ba9876543210",
  provider: "fal",
  providerName: "fal",
  endpoint: "/flux",
  input: { body: { prompt: "invite" } },
  estimate: { ...estimate, type: "PER_CALL", min: 0.025, max: 0.025, exact: true, basis: "$0.025 per call" },
  inputPending: true,
  label: "Make the invite",
};
const plan = { id: "p_0123456789ab", createdAt: now, sessionId: "term-1", layout: "steps", title: "Ramen and an invite", steps: [quote.id, step2.id] };
const flow = {
  id: "f_check",
  ask: "Find the best ramen in Kyoto and make the invite",
  phase: "ready",
  note: "",
  error: null,
  brief: "",
  planId: plan.id,
  priorId: null,
  terminalId: "term-1",
  workspaceId: "ws1",
  startedAt: now,
  retry: 0,
};
const settings = { cliPath: "/nonexistent/monid" };
const book = { quotes: { [quote.id]: quote }, allowances: {}, plans: {} };
const planned = {
  book: { quotes: { [quote.id]: { ...quote, planId: plan.id, step: 0, label: "Find ramen" }, [step2.id]: { ...step2, planId: plan.id, step: 1 } }, allowances: {}, plans: { [plan.id]: plan } },
  boards: { flow, studio: null, saved: [] },
};

export default defineCheck({
  noCli: { settings },
  quoteWaiting: { settings, storage: { book } },
  hiddenAmounts: { settings: { ...settings, hideAmounts: true }, storage: { book } },
  flowEmpty: { settings, persisted: { plugin: { "monid.tab": "flow" } } },
  flowReady: { settings, storage: planned, persisted: { plugin: { "monid.tab": "flow" } } },
  studioNoCli: { settings, persisted: { plugin: { "monid.tab": "studio" } } },
});
