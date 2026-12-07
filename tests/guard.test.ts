import { assert, test } from "orca/testing";

import type { Quote } from "../shared/contracts";
import { CONFIRM_WINDOW_MS, decide, findRun } from "../lib/monid/guard";
import { QuoteBook } from "../lib/monid/quotes";
import { RUN_COMMAND, quote } from "./fixtures";

const NOW = 2_000_000;
const bash = (command: string) => findRun("Bash", { command, description: "Run monid" });
const book = (...quotes: Quote[]) =>
  new QuoteBook({ quotes: Object.fromEntries(quotes.map((q) => [q.id, q])), allowances: {}, plans: {} }, () => undefined, () => NOW);

test("paid runs are seen in every form", () => {
  for (const command of [
    RUN_COMMAND,
    `NO_COLOR=1 ${RUN_COMMAND}`,
    `cd /tmp && ${RUN_COMMAND}`,
    `/opt/homebrew/bin/${RUN_COMMAND}`,
    "npx @monid-ai/cli@0.1.9 run -p apify -e /apidojo/tweet-scraper",
    "node /opt/homebrew/lib/node_modules/@monid-ai/cli/dist/index.js run -p apify -e /apidojo/tweet-scraper",
    "monid run --provider apify --endpoint /apidojo/tweet-scraper",
  ]) {
    const run = bash(command);
    assert.deepEqual([run?.provider, run?.endpoint], ["apify", "/apidojo/tweet-scraper"], command);
  }
  const script = findRun("execute_code", { code: 'subprocess.run(["monid", "run", "-p", "apify", "-e", "/apidojo/tweet-scraper"])' });
  assert.equal(script?.provider, "apify");
  const mcp = findRun("mcp__monid__monid_run", { provider: "apify", endpoint: "/x", input: { body: { a: 1 } } });
  assert.deepEqual([mcp?.provider, mcp?.endpoint, mcp?.input], ["apify", "/x", { body: { a: 1 } }]);
});

test("free calls and tools that only carry text are left alone", () => {
  for (const command of [
    "monid runs get -r 01M5HXFYAZY8KFSFY1D4J26MFJ -j",
    "monid runs list",
    "monid balance",
    "monid discover -q 'twitter posts'",
    "monid inspect -p apify -e /x",
    `monid run -p sfs -e /put -i '{"path":"a","sizeBytes":3}' -w`,
    "npm install -g @monid-ai/cli@0.1.9",
    "echo running monidrunner",
  ]) {
    assert.equal(bash(command), null, command);
  }
  assert.equal(findRun("Bash", { command: "ls", description: RUN_COMMAND }), null);
  assert.equal(findRun("mcp__monid__monid_discover", { query: "monid run" }), null);
  for (const tool of ["WebSearch", "Write", "Read", "browser_exec", "Task"]) {
    assert.equal(findRun(tool, { query: RUN_COMMAND, content: RUN_COMMAND }), null, tool);
  }
});

test("the input is read from -i, --query, --path, argv and -f", () => {
  assert.deepEqual(bash(RUN_COMMAND)?.input, { body: { searchTerms: ["ai"], maxItems: 10 } });
  assert.deepEqual(bash(`monid run -p a -e /x --query '{"q":1}' --path '{"id":"7"}'`)?.input, { queryParams: { q: 1 }, pathParams: { id: "7" } });
  const file = findRun("Bash", { command: "monid run -p a -e /x -f /tmp/in.json" }, (path) => (path === "/tmp/in.json" ? '{"n":2}' : null));
  assert.deepEqual(file?.input, { body: { n: 2 } });
  assert.equal(bash("monid run -p a -e /x -i \"$BODY\"")?.input, null);
  assert.equal(bash(`${RUN_COMMAND} ; monid run -p apify -e /other`)?.count, 2);
});

test("no quote: refuse and price one", () => {
  const decision = decide(bash(RUN_COMMAND)!, book(), "term-1", NOW);
  assert.equal(decision.kind, "quote");
});

test("a confirmed quote lets exactly that input through", () => {
  const confirmed = quote({ state: "confirmed", decidedAt: NOW - 1000 });
  assert.deepEqual(decide(bash(RUN_COMMAND)!, book(confirmed), "term-1", NOW), { kind: "allow", quoteId: confirmed.id, via: "card" });
  const bigger = bash(`monid run -p apify -e /apidojo/tweet-scraper -i '{"searchTerms":["ai"],"maxItems":500}'`)!;
  assert.equal(decide(bigger, book(confirmed), "term-1", NOW).kind, "quote");
  const used = quote({ state: "confirmed", decidedAt: NOW - 1000, usedAt: NOW - 500 });
  assert.equal(decide(bash(RUN_COMMAND)!, book(used), "term-1", NOW).kind, "quote");
  const stale = quote({ state: "confirmed", decidedAt: NOW - CONFIRM_WINDOW_MS - 1 });
  assert.equal(decide(bash(RUN_COMMAND)!, book(stale), "term-1", NOW).kind, "quote");
});

test("an open quote waits for Run, a cancelled one blocks", () => {
  const open = decide(bash(RUN_COMMAND)!, book(quote({ createdAt: NOW - 1000 })), "term-1", NOW);
  assert.equal(open.kind, "deny");
  assert.match(open.kind === "deny" ? open.reason : "", /waiting for the user/);
  const cancelled = decide(bash(RUN_COMMAND)!, book(quote({ state: "dismissed", decidedAt: NOW - 1000 })), "term-1", NOW);
  assert.match(cancelled.kind === "deny" ? cancelled.reason : "", /cancelled/);
});

test("a quote from another terminal or endpoint does not count", () => {
  const confirmed = quote({ state: "confirmed", decidedAt: NOW - 1000 });
  assert.equal(decide(bash(RUN_COMMAND)!, book(confirmed), "term-2", NOW).kind, "quote");
  assert.equal(decide(bash(RUN_COMMAND)!, book({ ...confirmed, endpoint: "/other" }), "term-1", NOW).kind, "quote");
  // A quote made in the panel has no terminal and serves any.
  assert.equal(decide(bash(RUN_COMMAND)!, book({ ...confirmed, sessionId: null }), "term-2", NOW).kind, "allow");
});

test("an allowance covers an open quote only when its worst case fits", () => {
  const open = quote({ createdAt: NOW - 1000 });
  const funded = book(open);
  funded.setAllowance("term-1", 0.25);
  assert.deepEqual(decide(bash(RUN_COMMAND)!, funded, "term-1", NOW), { kind: "allow", quoteId: open.id, via: "allowance", reserve: 0.05 });
  const tight = book(open);
  tight.setAllowance("term-1", 0.01);
  assert.equal(decide(bash(RUN_COMMAND)!, tight, "term-1", NOW).kind, "deny");
  const openEnded = book({ ...open, estimate: { ...open.estimate, max: null } });
  openEnded.setAllowance("term-1", 5);
  assert.equal(decide(bash(RUN_COMMAND)!, openEnded, "term-1", NOW).kind, "deny");
  assert.throws(() => funded.setAllowance("term-1", 6));
});

test("unreadable or ambiguous commands block", () => {
  for (const command of ["monid run -p apify", `${RUN_COMMAND} && monid run -p apify -e /other`, "monid run -p a -e /x -i \"$BODY\""]) {
    assert.equal(decide(bash(command)!, book(), "term-1", NOW).kind, "deny", command);
  }
});

test("a finished run settles its allowance at what it was charged", () => {
  const used = quote({ state: "confirmed", usedAt: NOW, usedVia: "allowance", reserved: 0.05, runId: "01M5HXFYAZY8KFSFY1D4J26MFJ" });
  const ledger = book(used);
  ledger.setAllowance("term-1", 0.25);
  ledger.charge("term-1", 0.05, 1);
  ledger.settle([{ runId: used.runId!, status: "COMPLETED", cost: { value: 0.01 } }]);
  assert.equal(ledger.get(used.id)?.charged, 0.01);
  assert.equal(ledger.allowance("term-1")?.remaining, 0.24);
});
