// Flow boards end to end over a fake Orca host and a fake monid CLI: the agent's files are written
// by the test, the way the launched agent would write them.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { assert, test } from "orca/testing";
import type { OrcaWorkerApi } from "orca/worker";

import { MonidClient, type Exec } from "../lib/monid/client";
import { decide, findRun } from "../lib/monid/guard";
import { QuoteBook } from "../lib/monid/quotes";
import { Studio } from "../lib/monid/studio";
import { Boards } from "../worker/boards";

const fakeCli: Exec = async (_file, args) => {
  const json = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: "", timedOut: false });
  if (args[0] === "inspect") {
    const provider = args[args.indexOf("-p") + 1];
    const endpoint = args[args.indexOf("-e") + 1];
    return json({ provider, providerName: provider, endpoint, price: { type: "PER_CALL", amount: { value: endpoint === "/dear" ? 1 : 0.01 } } });
  }
  if (args[0] === "balance") return json({ balance: { value: 5, currency: "USD" } });
  if (args[0] === "runs") return json({ items: [] });
  return json({});
};

function setup() {
  const root = mkdtempSync(join(tmpdir(), "monid-boards-"));
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const orca = {
    host: {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        if (method === "workspace.readContext") return { workspaceId: "ws1", branch: "main", displayName: "ws", terminals: [] };
        if (method === "agent.launch") return { terminalId: "agent-1" };
        if (method === "terminal.sendText") return { accepted: true };
        return { ok: true };
      },
    },
  } as unknown as OrcaWorkerApi;
  const client = new MonidClient({ exec: fakeCli, cliPath: () => "/bin/sh" });
  const book = new QuoteBook({ quotes: {}, allowances: {}, plans: {} }, () => undefined);
  const boards = new Boards({}, { orca, client, book, studio: new Studio(client), agent: () => "claude", save: () => undefined, changed: () => undefined, root });
  return { root, calls, book, boards, done: () => (boards.dispose(), rmSync(root, { recursive: true, force: true })) };
}

const PLAN = {
  title: "Ramen and an invite",
  steps: [
    { label: "Find ramen", provider: "apify", endpoint: "/maps", input: { body: { query: "ramen kyoto", maxItems: 5 } } },
    { label: "Make the invite", provider: "fal", endpoint: "/image", input: { body: { prompt: "invite" } }, input_pending: true },
  ],
};

test("an agent's plan file becomes a board, and Run hands the confirmed plan to that agent", async () => {
  const { root, calls, book, boards, done } = setup();
  try {
    const started = await boards.start("ramen in kyoto and an invite");
    assert.equal(started.flow?.phase, "planning");
    const launch = calls.find((c) => c.method === "agent.launch")!;
    assert.equal(launch.params.agent, "claude");
    const dir = join(root, started.flow!.id);
    assert.match(String(launch.params.prompt), new RegExp(join(dir, "plan-request.md").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    writeFileSync(join(dir, "plan.json"), JSON.stringify(PLAN));
    await boards.tick("flow");
    const ready = await boards.state("flow");
    assert.equal(ready.flow?.phase, "ready");
    assert.deepEqual(ready.plan?.quotes.map((q) => [q.label, q.state, q.sessionId]), [
      ["Find ramen", "open", "agent-1"],
      ["Make the invite", "open", "agent-1"],
    ]);
    assert.equal(ready.plan?.total.max, 0.02);

    const running = await boards.run("flow");
    assert.equal(running.flow?.phase, "running");
    const typed = calls.find((c) => c.method === "terminal.sendText")!;
    assert.equal(typed.params.terminalId, "agent-1");
    const instructions = readFileSync(join(dir, "run.md"), "utf8");
    const command = /```sh\n(monid run -p apify[^\n]+)\n```/.exec(instructions)![1];
    // The guard reads the step's input file and lets exactly this step through in the agent's terminal.
    const run = findRun("Bash", { command }, (path) => readFileSync(path, "utf8"));
    assert.deepEqual(run?.input, { body: { query: "ramen kyoto", maxItems: 5 } });
    assert.equal(decide(run!, book, "agent-1", Date.now()).kind, "allow");
    assert.equal(decide(run!, book, "someone-else", Date.now()).kind, "quote");
    // The chained step was quoted before its input existed, so it matches on its tool alone.
    const chained = findRun("Bash", { command: `monid run -p fal -e /image -i '{"prompt":"invite for Menya Inoichi"}'` })!;
    assert.equal(decide(chained, book, "agent-1", Date.now()).kind, "allow");

    writeFileSync(join(dir, "brief.txt"), "Menya Inoichi is the pick.");
    await boards.tick("flow");
    // No run reached Monid in this test, so the board says the run stopped short.
    assert.equal((await boards.state("flow")).flow?.phase, "stalled");
  } finally {
    done();
  }
});

test("a corrected plan with the same tools at no higher price carries on; a dearer one asks again", async () => {
  const { root, calls, boards, done } = setup();
  try {
    const started = await boards.start("ramen");
    const dir = join(root, started.flow!.id);
    writeFileSync(join(dir, "plan.json"), JSON.stringify(PLAN));
    await boards.tick("flow");
    await boards.run("flow");

    writeFileSync(join(dir, "replan.json"), JSON.stringify({ steps: [PLAN.steps[1], { ...PLAN.steps[0], input: { body: { query: "ramen" } } }] }));
    await boards.tick("flow");
    const corrected = await boards.state("flow");
    assert.deepEqual([corrected.flow?.phase, corrected.flow?.retry, corrected.plan?.state], ["running", 1, "confirmed"]);
    assert.equal(calls.filter((c) => c.method === "terminal.sendText").length, 2);

    writeFileSync(join(dir, "replan.json"), JSON.stringify({ steps: [PLAN.steps[0], { ...PLAN.steps[1], endpoint: "/dear" }] }));
    await boards.tick("flow");
    const asked = await boards.state("flow");
    assert.deepEqual([asked.flow?.phase, asked.plan?.state], ["ready", "open"]);
  } finally {
    done();
  }
});

test("a saved flow is laid out again without an agent, and run by a new one", async () => {
  const { root, calls, boards, done } = setup();
  try {
    const started = await boards.start("ramen");
    writeFileSync(join(root, started.flow!.id, "plan.json"), JSON.stringify(PLAN));
    await boards.tick("flow");
    const [saved] = boards.save();
    await boards.reset("flow");
    const launches = calls.filter((c) => c.method === "agent.launch").length;

    const again = await boards.reuse(saved.id);
    assert.deepEqual([again.flow?.phase, again.plan?.quotes.length, again.flow?.terminalId], ["ready", 2, null]);
    assert.equal(calls.filter((c) => c.method === "agent.launch").length, launches);
    const running = await boards.run("flow");
    assert.equal(running.flow?.terminalId, "agent-1");
    assert.ok(running.plan?.quotes.every((q) => q.sessionId === "agent-1" && q.state === "confirmed"));
  } finally {
    done();
  }
});
