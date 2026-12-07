// Shapes shared by the worker, the panel and lib/monid, and the panel <-> worker contract.
// Times are epoch milliseconds.

export type JsonObject = { [key: string]: unknown };

/** The three parts `monid run` takes: -i (or -f), --query and --path. */
export type RunInput = { body?: JsonObject; queryParams?: JsonObject; pathParams?: JsonObject };

/** A catalog entry as `monid discover` / `monid inspect` report it. */
export type CatalogItem = JsonObject & {
  provider?: string;
  providerName?: string;
  endpoint?: string;
  description?: string;
  method?: string;
  docUrl?: string;
  price?: JsonObject;
  metrics?: JsonObject;
  input?: JsonObject;
};

export type Wallet = { balance: number | null; held: number | null; currency: string };

/** A run as `monid runs list` / `monid runs get` report it. */
export type RunSummary = JsonObject & {
  runId?: string;
  provider?: string;
  providerName?: string;
  endpoint?: string;
  status?: string;
  cost?: { value?: number; currency?: string };
  createdAt?: string;
  stoppable?: boolean;
};

export type Estimate = {
  type: string;
  min: number | null;
  max: number | null;
  /** True only when the price does not depend on what comes back. */
  exact: boolean;
  basis: string;
  currency: string;
  notes: string[];
  unitPrice?: number;
  units?: number;
};

export type QuoteState = "open" | "confirmed" | "dismissed";

export type Quote = {
  id: string;
  createdAt: number;
  provider: string;
  providerName: string;
  endpoint: string;
  description: string;
  method: string | null;
  docUrl: string | null;
  input: RunInput;
  price: JsonObject | null;
  estimate: Estimate;
  metrics: JsonObject | null;
  balanceAtQuote: number | null;
  state: QuoteState;
  runId: string | null;
  /** The Orca terminal whose agent asked for the run; null for a quote made in the panel. */
  sessionId: string | null;
  decidedAt?: number;
  /** Set when the guard let a run through on this quote. */
  usedAt?: number;
  usedVia?: "card" | "allowance";
  /** The worst case set aside from an allowance until the run's real charge is known. */
  reserved?: number;
  charged?: number;
  /** Set on a step of a plan: the plan, its place in it and what it does. */
  planId?: string;
  step?: number;
  label?: string;
  /** Part of this step's input comes from an earlier step's result, so it was quoted before that
   *  input existed and the guard matches it on provider and endpoint only. */
  inputPending?: boolean;
};

/** One step of a plan as an agent or the Studio asks for it. */
export type PlanStepSpec = {
  label?: string;
  provider: string;
  endpoint: string;
  input?: RunInput;
  input_pending?: boolean;
  max_results?: number;
};

/** Several runs quoted as one, confirmed with one press. Each step is an ordinary quote. */
export type Plan = {
  id: string;
  createdAt: number;
  sessionId: string | null;
  /** `steps` run in order where they depend on each other; `compare` all do the same job. */
  layout: "steps" | "compare";
  title: string;
  steps: string[];
};

export type PlanTotal = { min: number | null; max: number | null; exact: boolean };

export type Allowance = { limit: number; spent: number; setAt: number; runs: number };
export type AllowanceView = Allowance & { remaining: number };

export type QuoteView = Quote & {
  expired: boolean;
  run: RunSummary | null;
  allowance: AllowanceView | null;
  canAllow: boolean;
};

export type PlanView = Plan & {
  quotes: QuoteView[];
  state: QuoteState;
  expired: boolean;
  total: PlanTotal;
  balance: number | null;
};

/** One record of a run's output, with the fields most lists share. */
export type ResultItem = {
  title?: string;
  subtitle?: string;
  text?: string;
  author?: string;
  rating?: number;
  reviews?: number;
  price?: string;
  image?: string;
  url?: string;
  likes?: number;
  shares?: number;
  views?: number;
  date?: string;
  category?: string;
  closed?: boolean;
  lat?: number;
  lng?: number;
};

export type MediaLink = { url: string; video: boolean };

/** What to draw for a finished run's output. */
export type ResultView =
  | { kind: "media"; media: MediaLink[]; total: number }
  | { kind: "facts"; facts: [string, string][]; total: number }
  | {
      kind: "places" | "products" | "posts" | "cards" | "table";
      items: ResultItem[];
      total: number;
      truncated: boolean;
      columns: string[];
      rows: string[][];
    };

export type RunResult = {
  runId: string;
  provider: string | null;
  providerName: string | null;
  endpoint: string | null;
  status: string | null;
  cost: number | null;
  resultCount: number | null;
  view: ResultView | null;
};

export type StudioKind = "image" | "video";

/** One way to send a prompt to a generation model: its fixed inputs and its price. */
export type StudioOption = {
  id: string;
  provider: string;
  providerName: string;
  endpoint: string;
  promptKey: string;
  fixed: JsonObject;
  metrics: JsonObject | null;
  description: string;
  label: string;
  estimate: Estimate;
};

export type BoardName = "flow" | "studio";
export type FlowPhase = "idle" | "planning" | "ready" | "running" | "done" | "failed" | "stalled";

/** A board: a plan laid out for one press on Run, and the agent terminal that plans and runs it. */
export type Flow = {
  id: string;
  ask: string;
  phase: FlowPhase;
  /** What the agent is doing now, or why the board waits. */
  note: string;
  error: string | null;
  brief: string;
  planId: string | null;
  /** The plan a corrected one replaced, while it runs. */
  priorId: string | null;
  terminalId: string | null;
  workspaceId: string | null;
  startedAt: number;
  /** Corrections run without asking again (at most two, same tools, no dearer). */
  retry: number;
};

export type SavedFlow = { id: string; title: string; ask: string; savedAt: number; steps: PlanStepSpec[] };

export type BoardState = { flow: Flow | null; plan: PlanView | null; saved: SavedFlow[] };

export type MonidErrorInfo = { code: string; message: string };

export type Overview = {
  cli: { installed: boolean; version: string | null };
  wallet: Wallet | null;
  runs: RunSummary[];
  error: MonidErrorInfo | null;
  allowances: Record<string, AllowanceView>;
  hideAmounts: boolean;
};

export type ToolView = CatalogItem & { estimate: Estimate };

declare module "orca" {
  interface PluginRequests {
    /** Balance, recent runs and allowances: what the panel header and runs tab draw. */
    overview: { output: Overview };
    /** Recent quotes, newest first, with the run each led to. */
    "quotes.list": { output: { quotes: QuoteView[]; preparing: number } };
    /** Confirm (Run) or dismiss (Cancel) an open quote. */
    "quote.state": { input: { id: string; state: "confirmed" | "dismissed" }; output: { quote: QuoteView | null } };
    /** Let the quote's terminal spend up to `limit` without asking, for 24 hours. 0 clears it. */
    "quote.allowance": { input: { id: string; limit: number }; output: { allowance: AllowanceView | null } };
    /** Price an input from the panel and keep it as a quote. Free. */
    "quote.create": {
      input: { provider: string; endpoint: string; input?: RunInput; maxResults?: number };
      output: { quote: QuoteView };
    };
    /** Price a cancelled or expired quote's run again, for the same terminal. Free. */
    "quote.again": { input: { id: string }; output: { quote: QuoteView } };
    "run.stop": { input: { runId: string }; output: { ok: true } };
    "run.result": { input: { runId: string }; output: { result: RunResult } };
    "plan.state": { input: { id: string; state: "confirmed" | "dismissed" }; output: { plan: PlanView | null } };
    /** The board's flow, its plan and the saved flows. */
    "board.state": { input: { board: BoardName }; output: BoardState };
    /** Flow: an agent plans `ask` with free discover and inspect, and the plan waits for Run. */
    "flow.start": { input: { ask: string }; output: BoardState };
    /** Lay a saved flow out again: as it was, or (with a new `ask`) adapted to a new subject. */
    "flow.reuse": { input: { savedId: string; ask?: string }; output: BoardState };
    "flow.save": { input: { title?: string }; output: BoardState };
    "flow.forget": { input: { savedId: string }; output: BoardState };
    /** Confirm the board's plan and have its agent run every step. */
    "board.run": { input: { board: BoardName }; output: BoardState };
    /** Clear the board, closing the agent terminal it opened. */
    "board.reset": { input: { board: BoardName }; output: BoardState };
    "studio.options": { input: { kind: StudioKind }; output: { options: StudioOption[] } };
    /** Studio: quote the same prompt on two to four models as one compare plan. Free. */
    "studio.send": { input: { kind: StudioKind; prompt: string; optionIds: string[] }; output: BoardState };
    discover: { input: { query: string }; output: { results: ToolView[]; query: string } };
    inspect: { input: { provider: string; endpoint: string }; output: { tool: ToolView } };
    estimate: { input: { provider: string; endpoint: string; input?: RunInput }; output: { estimate: Estimate } };
  }
  interface PluginPanelEvents {
    /** A quote was created, decided or used. */
    "quotes.changed": { id: string | null };
    /** A board's flow, plan or saved flows changed. */
    "board.changed": { board: BoardName };
  }
}
