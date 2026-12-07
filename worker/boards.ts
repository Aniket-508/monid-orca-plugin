// Flow and Studio boards. A board holds one plan the person confirms with one press on Run, and the
// agent terminal that plans and runs it.
//
// Orca has no hidden chats and no agent tools a plugin can add, so the worker talks to the agent
// through files in its own folder under the system temp directory: it launches an agent with a
// one-line prompt naming an instruction file, the agent writes `plan.json` (or `replan.json`, or
// `brief.txt`) back, and a timer here reads them. Planning only runs free `monid discover` and
// `monid inspect`; every paid step goes through the spend guard, which lets a step of a confirmed
// plan through once.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { OrcaWorkerApi } from "orca/worker";

import type { BoardName, BoardState, Flow, Plan, PlanStepSpec, Quote, SavedFlow, StudioKind } from "../shared/contracts";
import { TERMINAL, type MonidClient } from "../lib/monid/client";
import { createPlan, planTotal, planView, setPlanState } from "../lib/monid/plans";
import type { QuoteBook } from "../lib/monid/quotes";
import type { Studio } from "../lib/monid/studio";

const TICK_MS = 1_500;
const PLAN_TIMEOUT_MS = 4 * 60_000;
const RUN_TIMEOUT_MS = 20 * 60_000;
const DONE_GRACE_MS = 30_000; // after the agent says it is done, how long to wait for its file
const SAVED_MAX = 20;
const RETRIES_MAX = 2;
const FILE_MAX = 200_000;

export type BoardsData = { flow: Flow | null; studio: Flow | null; saved: SavedFlow[] };

export type BoardsDeps = {
  orca: OrcaWorkerApi;
  client: MonidClient;
  book: QuoteBook;
  studio: Studio;
  agent: () => string;
  save: (data: BoardsData) => void;
  changed: (board: BoardName) => void;
  /** The folder a board keeps its files in; replaced in tests. */
  root?: string;
};

const fail = (message: string) => Object.assign(new Error(message), { code: "invalid_params" });

function shellQuote(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function readJson(path: string): unknown {
  const text = readFileSync(path, "utf8");
  if (text.length > FILE_MAX) throw new Error(`${path} is too large.`);
  return JSON.parse(text);
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** A plan's steps as a saved flow keeps them. */
function stepsOf(quotes: Quote[]): PlanStepSpec[] {
  return quotes.map((q) => ({ label: q.label, provider: q.provider, endpoint: q.endpoint, input: q.input, input_pending: q.inputPending === true }));
}

const PLAN_SHAPE =
  '{ "title": "a short title", "steps": [ { "label": "what it gets or makes", "provider": "<slug>", "endpoint": "/<path>", ' +
  '"input": { "body": { } }, "input_pending": false } ] }';

function planRequest(dir: string, ask: string, saved: SavedFlow | null): string {
  const write = [
    `Write the plan as JSON (2 to 6 steps) to \`${join(dir, "plan.json")}\`, in this shape:`,
    "",
    "```json",
    PLAN_SHAPE,
    "```",
    "",
    "`input` holds `body`, `queryParams` and `pathParams` exactly as `monid inspect` reports them. Then stop and say \"Plan written.\" " +
      "The Monid panel prices the plan and waits for the user to press Run. Never run `monid run` now: it would be refused.",
  ];
  if (saved) {
    return [
      "# Lay out a saved Monid flow for a new request, and stop before anything paid runs",
      "",
      `New request: ${JSON.stringify(ask)}`,
      `It was saved for: ${JSON.stringify(saved.ask || saved.title)}`,
      "",
      "Keep the same tools in the same order: the same provider and endpoint for every step, and the same input_pending. " +
        "Change only the inputs and the labels so they fit the new request. Use `monid inspect` if you need to check an input. Do not look for other tools.",
      "",
      "The saved steps:",
      "",
      "```json",
      JSON.stringify(saved.steps, null, 2),
      "```",
      "",
      ...write,
    ].join("\n");
  }
  return [
    "# Plan this with Monid, and stop before anything paid runs",
    "",
    `Request: ${JSON.stringify(ask)}`,
    "",
    "- Pick 2 to 5 Monid tools with `monid discover` and `monid inspect`, which are free. Inspect every tool you pick and give each step every input it requires.",
    "- Give every step a label of a few words saying what it gets or makes.",
    "- If the request asks for something to be made (a picture, a poster, a clip), make that a step, and let it use what an earlier step found when that helps.",
    "- If it asks for several things to be made, make each one its own step, side by side. Never add a made thing that was not asked for.",
    "- Set input_pending on a step whose input needs an earlier step's result, and put that step right after the one it needs.",
    "- Leave input_pending off every other step: those run side by side. Chain only where a step really needs what another one found.",
    "",
    ...write,
  ].join("\n");
}

function runInstructions(dir: string, name: string, plan: Plan, quotes: Quote[]): string {
  const lines = [
    `# Run Monid plan ${plan.id}${plan.title ? `: ${plan.title}` : ""}`,
    "",
    `The user pressed Run on this plan in the Monid panel. That one yes covers every step below, once each, for 20 minutes.`,
    "",
    "Run each step's command exactly as written, one command per tool call. Start every step that waits on nothing at the same time, " +
      "as separate tool calls in one turn; do not wait for one to finish before starting the next. Then run the steps that use their results.",
    "",
  ];
  quotes.forEach((quote, index) => {
    const n = index + 1;
    const inputFile = join(dir, `${name}-step-${n}.input.json`);
    const command = ["monid", "run", "-p", quote.provider, "-e", quote.endpoint];
    if (quote.input.body) {
      writeFileSync(inputFile, JSON.stringify(quote.input.body, null, 2));
      command.push("-f", inputFile);
    }
    if (quote.input.queryParams) command.push("--query", shellQuote(JSON.stringify(quote.input.queryParams)));
    if (quote.input.pathParams) command.push("--path", shellQuote(JSON.stringify(quote.input.pathParams)));
    command.push("-w", "180", "-o", join(dir, `${name}-step-${n}.out.json`));
    lines.push(`## Step ${n}: ${quote.label || `${quote.providerName} ${quote.endpoint}`}`, "", "```sh", command.join(" "), "```", "");
    if (quote.inputPending) {
      lines.push(
        `This step needs an earlier step's result. Before running it, put the value from that step's output file into \`${inputFile}\`; ` +
          "keep the provider and endpoint as written.",
        "",
      );
    }
  });
  lines.push(
    "## If a step is refused or fails on its input",
    "",
    `Do not run a changed command. Write a corrected plan with only the steps that have not finished, using the same tools, to \`${join(dir, "replan.json")}\` ` +
      `in this shape, then stop:`,
    "",
    "```json",
    PLAN_SHAPE,
    "```",
    "",
    "## When every step is done",
    "",
    `Write a brief to \`${join(dir, "brief.txt")}\`: what was found or made, in 3 to 5 short lines of plain text. ` +
      "No table, no prices, no run ids, no file paths. Do not mention the plan, the steps or yourself. Then stop.",
  );
  return lines.join("\n");
}

export class Boards {
  private data: BoardsData;
  private root: string;
  private busy = new Set<BoardName>();
  /** When each agent terminal last said it was done, and whether it waits for the person. */
  private agents = new Map<string, { state: string; at: number }>();
  private timer: NodeJS.Timeout;

  constructor(
    stored: Partial<BoardsData>,
    private deps: BoardsDeps,
  ) {
    this.data = { flow: stored.flow ?? null, studio: stored.studio ?? null, saved: Array.isArray(stored.saved) ? stored.saved : [] };
    this.root = deps.root ?? join(tmpdir(), "monid-orca");
    this.timer = setInterval(() => {
      void this.tick("flow");
      void this.tick("studio");
    }, TICK_MS);
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  private dir(flow: Flow): string {
    const dir = join(this.root, flow.id);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private set(board: BoardName, flow: Flow | null): void {
    this.data[board] = flow;
    this.deps.save(this.data);
    this.deps.changed(board);
  }

  private patch(board: BoardName, patch: Partial<Flow>): void {
    const flow = this.data[board];
    if (flow) this.set(board, { ...flow, ...patch });
  }

  async state(board: BoardName): Promise<BoardState> {
    const flow = this.data[board];
    const plan = flow?.planId ? await planView(this.deps.book, this.deps.client, flow.planId) : null;
    return { flow, plan, saved: this.data.saved };
  }

  /** Orca reports each agent's status; a board uses it to notice an agent that stopped or waits. */
  agentStatus(terminalId: string | undefined, state: string, at: number): void {
    if (!terminalId) return;
    this.agents.set(terminalId, { state, at });
    for (const board of ["flow", "studio"] as const) {
      const flow = this.data[board];
      if (flow?.terminalId !== terminalId || (flow.phase !== "planning" && flow.phase !== "running")) continue;
      if (state === "blocked" || state === "waiting") this.patch(board, { note: "The agent is waiting for you in its terminal (a permission prompt or a question)." });
      else if (state === "working") this.patch(board, { note: flow.phase === "planning" ? "The agent is planning…" : "The agent is running the steps…" });
    }
  }

  private async focusedWorkspace(): Promise<string> {
    const context = await this.deps.orca.host.call("workspace.readContext", {});
    if (!context?.workspaceId) throw fail("Open a workspace in Orca first: the agent that plans and runs the board works there.");
    return context.workspaceId;
  }

  private async closeTerminal(flow: Flow | null): Promise<void> {
    if (!flow?.terminalId) return;
    await this.deps.orca.host.call("terminal.close", { terminalId: flow.terminalId }).catch(() => undefined);
  }

  private fresh(ask: string): Flow {
    return {
      id: newId("f"),
      ask,
      phase: "planning",
      note: "Starting the agent…",
      error: null,
      brief: "",
      planId: null,
      priorId: null,
      terminalId: null,
      workspaceId: null,
      startedAt: Date.now(),
      retry: 0,
    };
  }

  /** Flow: launch an agent that plans `ask` (or adapts a saved flow to it) and writes the plan. */
  async start(ask: string, saved: SavedFlow | null = null): Promise<BoardState> {
    const text = ask.replace(/[\x00-\x1f]+/g, " ").trim().slice(0, 500);
    if (!text) throw fail("Describe what you want first.");
    const workspaceId = await this.focusedWorkspace();
    await this.closeTerminal(this.data.flow);
    const flow = { ...this.fresh(text), workspaceId };
    const dir = this.dir(flow);
    writeFileSync(join(dir, "plan-request.md"), planRequest(dir, text, saved));
    this.set("flow", flow);
    try {
      const { terminalId } = await this.deps.orca.host.call("agent.launch", {
        workspaceId,
        agent: this.deps.agent(),
        prompt: `Read ${join(dir, "plan-request.md")} and follow it exactly. It plans a Monid flow with free calls only; nothing paid runs.`,
      });
      this.patch("flow", { terminalId, note: "The agent is planning…" });
    } catch (error) {
      this.patch("flow", { phase: "failed", note: "", error: `Could not start the agent: ${(error as Error).message}` });
    }
    return this.state("flow");
  }

  /** Lay a saved flow out again: as it was (priced here, no agent needed), or for a new subject. */
  async reuse(savedId: string, ask?: string): Promise<BoardState> {
    const saved = this.data.saved.find((s) => s.id === savedId);
    if (!saved) throw fail("No such saved flow.");
    const subject = (ask ?? "").trim();
    if (subject && subject !== saved.ask) return this.start(subject, saved);
    await this.closeTerminal(this.data.flow);
    const flow = { ...this.fresh(saved.ask || saved.title), note: "Pricing the saved steps…" };
    this.set("flow", flow);
    await this.price("flow", saved.steps, { title: saved.title, layout: "steps", sessionId: null });
    return this.state("flow");
  }

  save(title?: string): BoardState["saved"] {
    const flow = this.data.flow;
    const plan = flow?.planId ? this.deps.book.plan(flow.planId) : undefined;
    if (!flow || !plan) throw fail("There is no plan on the board to save.");
    const quotes = plan.steps.map((id) => this.deps.book.get(id)).filter((q): q is Quote => !!q);
    const entry: SavedFlow = { id: newId("s"), title: (title || plan.title || flow.ask).slice(0, 100), ask: flow.ask, savedAt: Date.now(), steps: stepsOf(quotes) };
    this.data.saved = [entry, ...this.data.saved.filter((s) => s.title !== entry.title)].slice(0, SAVED_MAX);
    this.deps.save(this.data);
    this.deps.changed("flow");
    return this.data.saved;
  }

  forget(savedId: string): void {
    this.data.saved = this.data.saved.filter((s) => s.id !== savedId);
    this.deps.save(this.data);
    this.deps.changed("flow");
  }

  /** Studio: the same prompt on two to four models, quoted as one compare plan. */
  async studioSend(kind: StudioKind, prompt: string, optionIds: string[]): Promise<BoardState> {
    const text = prompt.trim();
    if (!text) throw fail("Write a prompt first.");
    if (optionIds.length < 2 || optionIds.length > 4) throw fail("Pick two to four models.");
    const options = await this.deps.studio.options(kind);
    const picked = optionIds.map((id) => options.find((o) => o.id === id));
    if (picked.some((o) => !o)) throw fail("A model you picked is no longer offered. Pick again.");
    await this.closeTerminal(this.data.studio);
    this.set("studio", { ...this.fresh(text), note: "Pricing the models…" });
    const steps: PlanStepSpec[] = picked.map((o) => ({
      label: o!.label,
      provider: o!.provider,
      endpoint: o!.endpoint,
      input: { body: { ...o!.fixed, [o!.promptKey]: text } },
    }));
    await this.price("studio", steps, { title: text.slice(0, 60), layout: "compare", sessionId: null });
    return this.state("studio");
  }

  private async price(board: BoardName, steps: unknown, args: { title: string; layout: "steps" | "compare"; sessionId: string | null }): Promise<Plan | null> {
    try {
      const plan = await createPlan(this.deps.client, this.deps.book, { steps, now: Date.now(), ...args });
      this.patch(board, { planId: plan.id, phase: "ready", note: "", error: null });
      this.deps.changed(board);
      return plan;
    } catch (error) {
      this.patch(board, { phase: "failed", note: "", error: (error as Error).message });
      return null;
    }
  }

  /** Confirm the board's plan and have its agent run every step. */
  async run(board: BoardName): Promise<BoardState> {
    const flow = this.data[board];
    const plan = flow?.planId ? this.deps.book.plan(flow.planId) : undefined;
    if (!flow || !plan || flow.phase !== "ready") throw fail("There is no plan waiting for Run on this board.");
    setPlanState(this.deps.book, plan.id, "confirmed");
    this.deps.changed(board);
    await this.send(board, flow, plan, "run", "Run the Monid plan in", { phase: "running", note: "Starting the steps…", startedAt: Date.now(), brief: "", error: null });
    return this.state(board);
  }

  /** Write the run instructions and hand them to the board's agent, starting one if it has none. */
  private async send(board: BoardName, flow: Flow, plan: Plan, name: string, lead: string, patch: Partial<Flow>): Promise<void> {
    const dir = this.dir(flow);
    const quotes = plan.steps.map((id) => this.deps.book.get(id)).filter((q): q is Quote => !!q);
    const file = join(dir, `${name}.md`);
    writeFileSync(file, runInstructions(dir, name, plan, quotes));
    rmSync(join(dir, "brief.txt"), { force: true });
    const prompt = `${lead} ${file} exactly as it says.`;
    let terminalId = flow.terminalId;
    const typed = terminalId
      ? await this.deps.orca.host.call("terminal.sendText", { terminalId, text: prompt, enter: true }).then((r) => r.accepted, () => false)
      : false;
    try {
      if (!typed) {
        const workspaceId = flow.workspaceId ?? (await this.focusedWorkspace());
        terminalId = (await this.deps.orca.host.call("agent.launch", { workspaceId, agent: this.deps.agent(), prompt })).terminalId;
        patch = { ...patch, workspaceId };
      }
      // The yes is for this agent: the guard lets the plan's steps through in its terminal only.
      for (const quote of quotes) this.deps.book.update(quote.id, { sessionId: terminalId });
      this.patch(board, { ...patch, terminalId });
    } catch (error) {
      this.patch(board, { phase: "failed", note: "", error: `Could not start the agent: ${(error as Error).message}` });
    }
  }

  async reset(board: BoardName): Promise<BoardState> {
    const flow = this.data[board];
    await this.closeTerminal(flow);
    if (flow) rmSync(join(this.root, flow.id), { recursive: true, force: true });
    this.set(board, null);
    return this.state(board);
  }

  private agentStopped(flow: Flow, now: number): boolean {
    const status = flow.terminalId ? this.agents.get(flow.terminalId) : undefined;
    return !!status && status.state === "done" && status.at > flow.startedAt && now - status.at > DONE_GRACE_MS;
  }

  /** Read what the agent wrote back, and notice an agent that took too long or stopped. */
  async tick(board: BoardName): Promise<void> {
    const flow = this.data[board];
    if (!flow || (flow.phase !== "planning" && flow.phase !== "running") || this.busy.has(board)) return;
    this.busy.add(board);
    try {
      if (flow.phase === "planning") await this.tickPlanning(board, flow);
      else await this.tickRunning(board, flow);
    } catch (error) {
      this.patch(board, { phase: "failed", note: "", error: (error as Error).message });
    } finally {
      this.busy.delete(board);
    }
  }

  private async tickPlanning(board: BoardName, flow: Flow): Promise<void> {
    const now = Date.now();
    const file = join(this.dir(flow), "plan.json");
    if (existsSync(file)) {
      const written = readJson(file) as { title?: unknown; steps?: unknown };
      renameSync(file, join(this.dir(flow), `plan-${now}.json`));
      this.patch(board, { note: "Pricing the plan…" });
      await this.price(board, written?.steps, { title: String(written?.title ?? flow.ask), layout: "steps", sessionId: flow.terminalId });
    } else if (now - flow.startedAt > PLAN_TIMEOUT_MS) {
      this.patch(board, { phase: "failed", note: "", error: "The agent took too long to plan. Look at its terminal, or start again." });
    } else if (this.agentStopped(flow, now)) {
      this.patch(board, { phase: "failed", note: "", error: "The agent finished without writing a plan. Its terminal says why." });
    }
  }

  private async tickRunning(board: BoardName, flow: Flow): Promise<void> {
    const now = Date.now();
    const dir = this.dir(flow);
    const replan = join(dir, "replan.json");
    const brief = join(dir, "brief.txt");
    if (existsSync(replan)) {
      const written = readJson(replan) as { title?: unknown; steps?: unknown };
      renameSync(replan, join(dir, `replan-${now}.json`));
      await this.corrected(board, flow, written);
      return;
    }
    const view = flow.planId ? await planView(this.deps.book, this.deps.client, flow.planId) : null;
    const quotes = view?.quotes ?? [];
    const finished = quotes.filter((q) => q.run && TERMINAL[String(q.run.status)]).length;
    if (existsSync(brief)) {
      const text = readFileSync(brief, "utf8").slice(0, 2_000).trim();
      if (quotes.length && finished < quotes.length) {
        this.patch(board, { phase: "stalled", note: "", error: text.split("\n")[0] || "The agent stopped before every step had run." });
      } else {
        this.patch(board, { phase: "done", note: "", brief: text });
      }
    } else if (now - flow.startedAt > RUN_TIMEOUT_MS) {
      this.patch(board, { phase: "stalled", note: "", error: "The run took longer than 20 minutes. Look at the agent's terminal." });
    } else if (this.agentStopped(flow, now)) {
      this.patch(board, { phase: "stalled", note: "", error: "The agent stopped before writing its brief. Its terminal says why." });
    } else if (quotes.length) {
      const note = `${finished} of ${quotes.length} steps finished`;
      if (flow.note !== note && !flow.note.startsWith("The agent is waiting")) this.patch(board, { note });
    }
  }

  /** A step failed on its input and the agent wrote a corrected plan. The yes already given was for
   *  these tools at this price: a correction for the same tools, costing no more, runs at once (at
   *  most twice); anything else waits for Run again. */
  private async corrected(board: BoardName, flow: Flow, written: { title?: unknown; steps?: unknown }): Promise<void> {
    const before = flow.planId ? this.deps.book.plan(flow.planId) : undefined;
    const beforeQuotes = (before?.steps ?? []).map((id) => this.deps.book.get(id)).filter((q): q is Quote => !!q);
    this.patch(board, { note: "Pricing the corrected steps…" });
    const next = await createPlan(this.deps.client, this.deps.book, {
      steps: written?.steps,
      sessionId: flow.terminalId,
      layout: before?.layout,
      title: written?.title ?? before?.title,
      now: Date.now(),
    }).catch((error: Error) => {
      this.patch(board, { phase: "stalled", note: "", error: `The agent's corrected plan could not be priced: ${error.message}` });
      return null;
    });
    if (!next) return;
    const nextQuotes = next.steps.map((id) => this.deps.book.get(id)).filter((q): q is Quote => !!q);
    const tools = new Set(beforeQuotes.map((q) => `${q.provider} ${q.endpoint}`));
    const sameTools = nextQuotes.every((q) => tools.has(`${q.provider} ${q.endpoint}`));
    const cap = planTotal(beforeQuotes).max;
    const max = planTotal(nextQuotes).max;
    const within = cap !== null && max !== null && max <= cap + 1e-9;
    const priorId = flow.priorId ?? flow.planId;
    if (sameTools && within && flow.retry < RETRIES_MAX) {
      setPlanState(this.deps.book, next.id, "confirmed");
      const current = { ...flow, planId: next.id, priorId, retry: flow.retry + 1 };
      await this.send(board, current, next, `run-${current.retry + 1}`, "Run the corrected Monid plan in", {
        planId: next.id,
        priorId,
        retry: current.retry,
        note: "Correcting a step and carrying on…",
      });
      return;
    }
    this.patch(board, {
      planId: next.id,
      priorId,
      phase: "ready",
      note: "The agent changed the plan, so it needs your yes again. Press Run to go.",
    });
  }
}
