// Runs worker/main.ts's activate(orca) over a mock host. The CLI path points nowhere, so nothing
// here reaches Monid.
import { assert, mockHost, mountWorker, test } from "orca/testing";

import * as main from "../worker/main";
import { RUN_COMMAND, quote, storedBook } from "./fixtures";

const settings = { cliPath: "/nonexistent/monid", hideAmounts: false };
const tool = (command: string) => ({ agent: "claude", workspaceId: "w1", terminalId: "term-1", tool: "Bash", input: { command } });

test("other tool calls pass untouched", async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings }) });
  assert.equal((await worker.hooks.fire("agent.tool.before", tool("ls -la"))).kind, "continue");
  await worker.deactivate();
});

test("an unquoted paid run is refused, naming the quote being priced", async () => {
  const worker = await mountWorker(main, { host: mockHost({ settings }) });
  const result = await worker.hooks.fire("agent.tool.before", tool(RUN_COMMAND));
  assert.equal(result.kind, "deny");
  assert.match(result.kind === "deny" ? result.reason : "", /quote \(q_[0-9a-f]{12}\)/);
  await worker.deactivate();
});

test("a confirmed quote lets one run through, then it is spent", async () => {
  const confirmed = quote({ state: "confirmed", decidedAt: Date.now(), createdAt: Date.now() });
  const worker = await mountWorker(main, { host: mockHost({ settings, storage: storedBook(confirmed) }) });
  assert.equal((await worker.hooks.fire("agent.tool.before", tool(RUN_COMMAND))).kind, "continue");
  assert.equal((await worker.hooks.fire("agent.tool.before", tool(RUN_COMMAND))).kind, "deny");
  await worker.deactivate();
});

test("a run that never started gives the confirmation back", async () => {
  const confirmed = quote({ state: "confirmed", decidedAt: Date.now(), createdAt: Date.now() });
  const worker = await mountWorker(main, { host: mockHost({ settings, storage: storedBook(confirmed) }) });
  assert.equal((await worker.hooks.fire("agent.tool.before", tool(RUN_COMMAND))).kind, "continue");
  await worker.hooks.fire("agent.tool.after", { ...tool(RUN_COMMAND), output: { exit_code: 1, stderr: "unknown flag" } });
  assert.equal((await worker.hooks.fire("agent.tool.before", tool(RUN_COMMAND))).kind, "continue");
  await worker.deactivate();
});

test("the panel can confirm an open quote", async () => {
  const open = quote({ createdAt: Date.now(), sessionId: null });
  const worker = await mountWorker(main, { host: mockHost({ settings, storage: storedBook(open) }) });
  const answer = await worker.request("quote.state", { id: open.id, state: "confirmed" });
  assert.equal(answer.quote?.state, "confirmed");
  assert.deepEqual(worker.posts.at(-1), { event: "quotes.changed", payload: { id: open.id } });
  const overview = await worker.request("overview");
  assert.equal(overview.error?.code, "CLI_MISSING");
  await worker.deactivate();
});
