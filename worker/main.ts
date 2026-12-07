// The Monid worker: free CLI reads for the panel and status bar, quotes, and the spend guard on
// `agent.tool.before`. Nothing here starts a paid run; stopping one happens only on a press.

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import type { JsonValue, OrcaWorkerApi } from "orca/worker";

import type { Allowance, Overview, Plan, Quote, QuoteView, RunResult, RunSummary, SavedFlow } from "../shared/contracts";
import { MonidClient, MonidError, TERMINAL, type RunTimes } from "../lib/monid/client";
import { asObject, cleanInput } from "../lib/monid/json";
import { estimate, money, priceText } from "../lib/monid/estimate";
import { RELEASE_WINDOW_MS, RUN_ID, decide, findRun, quoteReason } from "../lib/monid/guard";
import { planView, setPlanState } from "../lib/monid/plans";
import { QuoteBook, newQuoteId, priceQuote, type BookData } from "../lib/monid/quotes";
import { view as resultView } from "../lib/monid/results";
import { Studio } from "../lib/monid/studio";
import { Boards, type BoardsData } from "./boards";

const STATUS_EVERY_MS = 60_000;
const QUOTES_LISTED = 20;
const INPUT_FILE_MAX = 1_000_000;

let statusTimer: NodeJS.Timeout | undefined;
let boards: Boards | undefined;
let writes: Promise<unknown> = Promise.resolve();

/** `-f <file>` input for the guard: an absolute (or ~) path only, since a relative one depends on a
 *  shell directory the hook is not told. */
function readInputFile(name: string): string | null {
  const path = name.startsWith("~/") ? join(homedir(), name.slice(2)) : name;
  if (!isAbsolute(path)) return null;
  try {
    return statSync(path).size > INPUT_FILE_MAX ? null : readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function errorInfo(error: unknown): { code: string; message: string } {
  if (error instanceof MonidError) return error.toJSON();
  return { code: "ERROR", message: error instanceof Error ? error.message : String(error) };
}

/** True when a finished tool call's output says it failed. */
function failed(output: unknown): boolean {
  if (typeof output === "string") {
    try {
      return failed(JSON.parse(output));
    } catch {
      return false;
    }
  }
  const data = asObject(output);
  const code = data.exit_code ?? data.exitCode ?? data.returncode;
  return (typeof code === "number" && code !== 0) || Boolean(data.error) || data.is_error === true || data.isError === true;
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const settings = { hideAmounts: false, cliPath: "", agent: "claude" };
  const loadSettings = async () => {
    const all = await orca.settings.get();
    settings.hideAmounts = all.hideAmounts === true;
    settings.cliPath = typeof all.cliPath === "string" ? all.cliPath.trim() : "";
    settings.agent = typeof all.agent === "string" && all.agent ? all.agent : "claude";
  };
  await loadSettings();

  const persist = (key: string, value: unknown) => {
    writes = writes
      .then(() => orca.storage.set(key, value as JsonValue))
      .catch((error) => orca.log(`could not save ${key}: ${errorInfo(error).message}`));
  };

  const stored = asObject(await orca.storage.get("book"));
  const book = new QuoteBook(
    {
      quotes: asObject(stored.quotes) as Record<string, Quote>,
      allowances: asObject(stored.allowances) as Record<string, Allowance>,
      plans: asObject(stored.plans) as Record<string, Plan>,
    } satisfies BookData,
    (data) => persist("book", data),
  );
  const client = new MonidClient({
    cliPath: () => settings.cliPath,
    times: asObject(await orca.storage.get("runTimes")) as RunTimes,
    onTimes: (times) => persist("runTimes", times),
  });

  const amount = (value: number | null | undefined) => (settings.hideAmounts ? "••••" : value == null ? "–" : money(value));
  const changed = (id: string | null) => orca.panels.post("quotes.changed", { id });
  const notify = (title: string, body: string) => {
    void orca.host.call("notifications.show", { title, body }).catch(() => undefined);
  };

  // -- Status bar ----------------------------------------------------------------------------

  const refreshStatus = async () => {
    let update: { text: string; tone: "neutral" | "warning"; tooltip: string };
    try {
      const wallet = await client.balance(STATUS_EVERY_MS / 2);
      const low = wallet.balance !== null && wallet.balance < 1;
      update = {
        text: `Monid ${amount(wallet.balance)}`,
        tone: low ? "warning" : "neutral",
        tooltip: `Monid balance${wallet.held ? `, ${amount(wallet.held)} held` : ""}`,
      };
    } catch (error) {
      const info = errorInfo(error);
      update = { text: info.code === "CLI_MISSING" ? "Monid: no CLI" : "Monid: offline", tone: "warning", tooltip: info.message };
    }
    await orca.host.call("statusBar.update", { id: "balance", ...update }).catch(() => undefined);
  };
  orca.settings.onDidChange(() => {
    void loadSettings().then(refreshStatus);
  });
  void refreshStatus();
  statusTimer = setInterval(() => void refreshStatus(), STATUS_EVERY_MS);

  // -- Quotes --------------------------------------------------------------------------------

  /** Runs being priced for the guard, keyed by what they run, so a quick retry does not price twice. */
  const preparing = new Map<string, string>();

  const prepare = async (key: string, id: string, run: { provider: string; endpoint: string; input: unknown; sessionId: string | null }) => {
    try {
      const quote = await priceQuote(client, { id, ...run, now: Date.now() });
      book.add([quote]);
      changed(quote.id);
      notify("Monid quote waiting", `${quote.providerName} ${quote.endpoint}: ${settings.hideAmounts ? "price hidden" : priceText(quote.estimate)}. Press Run in the Monid panel to allow it.`);
    } catch (error) {
      const info = errorInfo(error);
      orca.log(`could not price ${run.provider} ${run.endpoint}: ${info.code} ${info.message}`);
      notify("Monid could not price a run", `${run.provider} ${run.endpoint}: ${info.message}`);
    } finally {
      preparing.delete(key);
    }
  };

  const view = async (id: string): Promise<QuoteView> => {
    const found = await book.view(id, client);
    if (!found) throw Object.assign(new Error("No such quote."), { code: "invalid_params" });
    return found;
  };

  // -- The spend guard -----------------------------------------------------------------------

  orca.hooks.on("agent.tool.before", (event) => {
    // Decide synchronously: anything awaited before the answer could time out and turn a deny into
    // a pass (the hook lists `onError: "deny"`, so a crash here refuses the call instead).
    const run = findRun(event.tool, event.input, readInputFile);
    if (!run) return undefined;
    const session = event.terminalId ?? null;
    const now = Date.now();
    const decision = decide(run, book, session, now);
    switch (decision.kind) {
      case "allow": {
        const quote = book.get(decision.quoteId)!;
        if (decision.via === "allowance" && quote.sessionId) {
          book.charge(quote.sessionId, decision.reserve ?? 0, 1);
          book.update(quote.id, { usedAt: now, usedVia: "allowance", state: "confirmed", decidedAt: now, reserved: decision.reserve });
        } else {
          book.update(quote.id, { usedAt: now, usedVia: "card" });
        }
        changed(quote.id);
        return undefined;
      }
      case "deny":
        return { deny: decision.reason };
      case "quote": {
        const key = JSON.stringify([decision.provider, decision.endpoint, decision.input, session]);
        const pending = preparing.get(key);
        if (pending) {
          return {
            deny: `Blocked by the Monid spend guard: quote ${pending} for this run is still being priced. Ask the user to press Run on it in the Monid panel once it appears, then run this exact command again.`,
          };
        }
        const id = newQuoteId();
        preparing.set(key, id);
        setTimeout(() => void prepare(key, id, { provider: decision.provider, endpoint: decision.endpoint, input: decision.input, sessionId: session }));
        return { deny: quoteReason(decision.why, id) };
      }
    }
  });

  orca.hooks.on("agent.tool.after", (event) => {
    const run = findRun(event.tool, event.input, readInputFile);
    if (!run?.provider || !run.endpoint) return;
    const text = typeof event.output === "string" ? event.output : JSON.stringify(event.output ?? null);
    const now = Date.now();
    const used = book
      .list()
      .filter((q) => q.provider === run.provider && q.endpoint === run.endpoint && q.usedAt && !q.runId && now - q.usedAt <= RELEASE_WINDOW_MS)
      .sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0))[0];
    if (!used) return;
    const runId = RUN_ID.exec(text)?.[0];
    if (runId) {
      // The run exists: tie it to the quote that let it through.
      book.update(used.id, { runId });
    } else if (failed(event.output)) {
      // Nothing ran, so the yes (and any amount set aside) goes back, and a typo does not cost a second press.
      if (used.usedVia === "allowance" && used.sessionId) {
        book.charge(used.sessionId, -(used.reserved ?? 0), -1);
        book.update(used.id, { state: "open" }, ["usedAt", "usedVia", "decidedAt", "reserved"]);
      } else {
        book.update(used.id, {}, ["usedAt", "usedVia"]);
      }
    } else {
      return;
    }
    changed(used.id);
  });

  // -- Commands ------------------------------------------------------------------------------

  orca.commands.register("monid.balance", async () => {
    try {
      const wallet = await client.balance();
      return `Monid balance: ${amount(wallet.balance)}${wallet.held ? ` (${amount(wallet.held)} held)` : ""}`;
    } catch (error) {
      return `Monid: ${errorInfo(error).message}`;
    }
  });

  const decideLatest = (state: "confirmed" | "dismissed") => {
    const quote = book.latestOpen();
    if (!quote) return "No open Monid quote.";
    book.setState(quote.id, state);
    changed(quote.id);
    const what = `${quote.providerName} ${quote.endpoint}, ${settings.hideAmounts ? "price hidden" : priceText(quote.estimate)}`;
    return state === "confirmed" ? `Confirmed ${quote.id} (${what}). The agent can run it now.` : `Cancelled ${quote.id} (${what}).`;
  };
  orca.commands.register("monid.confirmLatest", () => decideLatest("confirmed"));
  orca.commands.register("monid.cancelLatest", () => decideLatest("dismissed"));

  // -- Panel requests ------------------------------------------------------------------------

  orca.panels.handle("overview", async (): Promise<Overview> => {
    const out: Overview = {
      cli: { installed: client.path() !== null, version: null },
      wallet: null,
      runs: [],
      error: null,
      allowances: book.allowances(),
      hideAmounts: settings.hideAmounts,
    };
    if (!out.cli.installed) {
      out.error = { code: "CLI_MISSING", message: "The monid CLI is not installed." };
      return out;
    }
    try {
      out.cli.version = await client.version();
      out.wallet = await client.balance();
      const items = await client.runs(20);
      if (book.settle(items)) out.allowances = book.allowances();
      out.runs = await Promise.all(
        items.map(async (run): Promise<RunSummary> => {
          if (TERMINAL[String(run.status)] || !run.runId) return run;
          // Only a run still in flight is worth a second call, to learn whether it can be stopped.
          const detail = await client.runDetail(run.runId).catch(() => null);
          return { ...run, stoppable: detail?.stoppable === true };
        }),
      );
    } catch (error) {
      out.error = errorInfo(error);
    }
    return out;
  });

  orca.panels.handle("quotes.list", async () => {
    const newest = book
      .list()
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, QUOTES_LISTED);
    const quotes = (await Promise.all(newest.map((q) => book.view(q.id, client)))).filter((q): q is QuoteView => q !== null);
    return { quotes, preparing: preparing.size };
  });

  orca.panels.handle("quote.state", async ({ id, state }) => {
    if (state !== "confirmed" && state !== "dismissed") throw Object.assign(new Error("state must be confirmed or dismissed."), { code: "invalid_params" });
    if (!book.setState(id, state)) return { quote: null };
    changed(id);
    return { quote: await view(id) };
  });

  orca.panels.handle("quote.allowance", async ({ id, limit }) => {
    const quote = book.get(id);
    if (!quote) throw Object.assign(new Error("No such quote."), { code: "invalid_params" });
    const allowance = book.setAllowance(quote.sessionId, limit);
    changed(id);
    return { allowance };
  });

  orca.panels.handle("quote.create", async ({ provider, endpoint, input, maxResults }) => {
    const quote = await priceQuote(client, { id: newQuoteId(), provider, endpoint, input, maxResults, sessionId: null, now: Date.now() });
    book.add([quote]);
    changed(quote.id);
    return { quote: await view(quote.id) };
  });

  orca.panels.handle("quote.again", async ({ id }) => {
    const old = book.get(id);
    if (!old) throw Object.assign(new Error("No such quote."), { code: "invalid_params" });
    const quote = await priceQuote(client, {
      id: newQuoteId(),
      provider: old.provider,
      endpoint: old.endpoint,
      input: old.input,
      maxResults: old.estimate.units ?? null,
      sessionId: old.sessionId,
      now: Date.now(),
    });
    book.add([quote]);
    changed(quote.id);
    return { quote: await view(quote.id) };
  });

  orca.panels.handle("run.stop", async ({ runId }) => {
    await client.stopRun(runId);
    return { ok: true as const };
  });

  const results = new Map<string, RunResult>();
  orca.panels.handle("run.result", async ({ runId }) => {
    const cached = results.get(runId);
    if (cached) return { result: cached };
    const detail = await client.runDetail(runId);
    const cost = asObject(detail.cost).value;
    const result: RunResult = {
      runId,
      provider: typeof detail.provider === "string" ? detail.provider : null,
      providerName: typeof detail.providerName === "string" ? detail.providerName : typeof detail.provider === "string" ? detail.provider : null,
      endpoint: typeof detail.endpoint === "string" ? detail.endpoint : null,
      status: typeof detail.status === "string" ? detail.status : null,
      cost: typeof cost === "number" ? cost : null,
      resultCount: typeof detail.resultCount === "number" ? detail.resultCount : null,
      view: detail.status === "COMPLETED" ? resultView(detail.output) : null,
    };
    if (TERMINAL[String(result.status)]) {
      if (results.size > 60) results.clear();
      results.set(runId, result);
    }
    return { result };
  });

  // -- Plans, Flow and Studio ----------------------------------------------------------------

  const studio = new Studio(client);
  const storedBoards = asObject(await orca.storage.get("boards"));
  const board = new Boards(
    {
      flow: (storedBoards.flow as BoardsData["flow"]) ?? null,
      studio: (storedBoards.studio as BoardsData["studio"]) ?? null,
      saved: Array.isArray(storedBoards.saved) ? (storedBoards.saved as SavedFlow[]) : [],
    },
    {
      orca,
      client,
      book,
      studio,
      agent: () => settings.agent,
      save: (data) => persist("boards", data),
      changed: (name) => orca.panels.post("board.changed", { board: name }),
    },
  );
  boards = board;
  orca.events.on("agent.status.changed", (event) => board.agentStatus(event.terminalId, event.state, event.receivedAt));

  orca.panels.handle("plan.state", async ({ id, state }) => {
    if (!setPlanState(book, id, state)) return { plan: null };
    changed(null);
    return { plan: await planView(book, client, id) };
  });
  orca.panels.handle("board.state", ({ board: name }) => board.state(name));
  orca.panels.handle("board.run", ({ board: name }) => board.run(name));
  orca.panels.handle("board.reset", ({ board: name }) => board.reset(name));
  orca.panels.handle("flow.start", ({ ask }) => board.start(ask));
  orca.panels.handle("flow.reuse", ({ savedId, ask }) => board.reuse(savedId, ask));
  orca.panels.handle("flow.save", ({ title }) => {
    board.save(title);
    return board.state("flow");
  });
  orca.panels.handle("flow.forget", ({ savedId }) => {
    board.forget(savedId);
    return board.state("flow");
  });
  orca.panels.handle("studio.options", async ({ kind }) => ({ options: await studio.options(kind) }));
  orca.panels.handle("studio.send", ({ kind, prompt, optionIds }) => board.studioSend(kind, prompt, optionIds));

  orca.panels.handle("discover", async ({ query }) => {
    const found = await client.discover(query);
    return { query: found.query, results: found.results.map((item) => ({ ...item, estimate: estimate(item.price, {}) })) };
  });

  orca.panels.handle("inspect", async ({ provider, endpoint }) => {
    const detail = await client.inspect(provider, endpoint);
    return { tool: { ...detail, estimate: estimate(detail.price, {}) } };
  });

  orca.panels.handle("estimate", async ({ provider, endpoint, input }) => {
    const detail = await client.inspect(provider, endpoint);
    return { estimate: estimate(detail.price, cleanInput(input)) };
  });
}

export async function deactivate(): Promise<void> {
  clearInterval(statusTimer);
  statusTimer = undefined;
  boards?.dispose();
  boards = undefined;
  await writes;
}
