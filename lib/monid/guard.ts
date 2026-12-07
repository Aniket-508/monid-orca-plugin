// The spend guard: no Monid run starts without the person's yes for that run.
//
// A skill is advice a model can skip; this is the rule in code. Orca's `agent.tool.before` hook
// hands every tool call an agent makes to the worker, which acts only on one that would start a
// paid Monid run (`monid run` in a shell, or the `monid_run` MCP tool):
//
// - a quote for that exact run was confirmed (Run in the panel) in the last ten minutes: it goes
//   ahead, once;
// - the terminal has an allowance and the quoted run's worst case fits in what is left: it goes
//   ahead, and the worst case comes off the allowance until the real charge is known;
// - a quote is open but nobody pressed Run: the call is refused until they do;
// - no usable quote: the call is refused and the worker prices one for the panel.
//
// It guards against a skipped step, not a sandbox: a command built to hide what it runs is out of
// scope. Only tools that can start a process are read; a message that merely contains the words
// `monid run` is not a run. Free calls (discover, inspect, balance, runs, the sfs file store) are
// never touched. Ported from hermes-monid-plugin guard.py.

import type { Quote, RunInput } from "../../shared/contracts";
import { asObject, cleanInput } from "./json";
import { QUOTE_TTL_MS, worstCase, type QuoteBook } from "./quotes";

export const CONFIRM_WINDOW_MS = 10 * 60_000; // how long a press on Run stays good for
export const PLAN_WINDOW_MS = 20 * 60_000; // a plan runs its steps one after another, so its yes lasts longer
export const RELEASE_WINDOW_MS = 3 * 60_000; // a run that never started gives its yes back within this
const FREE_PROVIDERS: Record<string, true> = { sfs: true }; // signing an upload or a download is free
const INPUT_FILE_MAX = 1_000_000;
const SCAN_BUDGET = 200_000;

// `monid run`, `npx @monid-ai/cli run`, the CLI's own script run through node, and the argv form
// scripts use: ["monid", "run", ...]. `monid runs get` is a free read and must not match.
const RUN =
  /(?<![\w.@-])monid(?:\.cmd|\.exe)?["']?\s*(?:,\s*)?["']?run(?![\w-])|@monid-ai\/cli(?:@[\w.-]+)?(?:\/[\w./-]*)?["']?\s*(?:,\s*)?["']?run(?![\w-])/g;
const PROVIDER = /(?:(?<![\w-])-p|--provider)["']?[\s,=]+["']?([A-Za-z0-9][A-Za-z0-9._-]*)/;
const ENDPOINT = /(?:(?<![\w-])-e|--endpoint)["']?[\s,=]+["']?(\/[^\s"',;|&)]*)/;
export const RUN_ID = /\b[0-9A-HJKMNP-TV-Z]{26}\b/;
const SEP = String.raw`["']?(?:\s*,\s*|\s+|=)`;
const INPUT_FLAGS = {
  body: new RegExp(String.raw`(?<![\w-])(?:-i|--input)(?![\w-])` + SEP, "g"),
  file: new RegExp(String.raw`(?<![\w-])(?:-f|--input-file)(?![\w-])` + SEP, "g"),
  queryParams: new RegExp(String.raw`(?<![\w-])--query(?![\w-])` + SEP, "g"),
  pathParams: new RegExp(String.raw`(?<![\w-])--path(?![\w-])` + SEP, "g"),
};

// The tools that can start a process. Only these are read for a `monid run` command.
const EXEC_TOOLS: Record<string, true> = { terminal: true, execute_code: true };
const EXEC_HINTS = ["terminal", "shell", "bash", "exec_command", "run_command"];

export type FoundRun = {
  provider: string | null;
  endpoint: string | null;
  /** Paid runs the call would start. */
  count: number;
  /** The input it sends, or null when it cannot be read from the command. */
  input: RunInput | null;
};

/** Reads a file named by `-f`, or null when it cannot be read now. */
export type ReadInputFile = (path: string) => string | null;

function collectStrings(value: unknown, out: string[], budget: { left: number }): void {
  if (budget.left <= 0) return;
  if (typeof value === "string") {
    out.push(value.slice(0, budget.left));
    budget.left -= value.length;
  } else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, budget);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, out, budget);
  }
}

/** The run's own words: up to the first unquoted `;`, `|` or `&`, so a flag on the next command
 *  is not read as part of this run. */
function commandPart(segment: string): string {
  let quote: string | null = null;
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i];
    if (quote) {
      if (char === "\\" && quote === '"') i++;
      else if (char === quote) quote = null;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === ";" || char === "|" || char === "&") return segment.slice(0, i);
  }
  return segment;
}

/** One shell or argv word at the start of `text`: quoted (single quotes literal, double quotes
 *  with backslash escapes) or bare. null when a quote never ends. */
function word(text: string): string | null {
  if (!text) return null;
  const quote = text[0];
  if (quote !== "'" && quote !== '"') return /^[^\s;|&)\]]+/.exec(text)?.[0] ?? null;
  let out = "";
  for (let i = 1; i < text.length; i++) {
    const char = text[i];
    if (char === "\\" && quote === '"' && i + 1 < text.length) {
      out += text[++i];
      continue;
    }
    if (char === quote) return out;
    out += char;
  }
  return null;
}

/** [given, value] for the last time `flag` appears, as the CLI keeps the last one. */
function flagValue(segment: string, flag: RegExp): [boolean, string | null] {
  const hits = [...segment.matchAll(flag)];
  if (!hits.length) return [false, null];
  const last = hits[hits.length - 1];
  return [true, word(segment.slice(last.index + last[0].length))];
}

function jsonObject(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** The input a shell `monid run` sends, in the shape a quote keeps, or null when it cannot be read
 *  from the command (not JSON, built at run time, or a file that cannot be read now). */
function shellInput(segment: string, readFile: ReadInputFile): RunInput | null {
  const command = commandPart(segment);
  const parts: Record<string, unknown> = {};
  let [given, body] = flagValue(command, INPUT_FLAGS.body);
  if (!given) {
    const [fileGiven, name] = flagValue(command, INPUT_FLAGS.file);
    given = fileGiven;
    const text = fileGiven && name ? readFile(name) : null;
    body = text !== null && text.length <= INPUT_FILE_MAX ? text : null;
  }
  if (given) {
    parts.body = jsonObject(body);
    if (parts.body === null) return null;
  }
  for (const key of ["queryParams", "pathParams"] as const) {
    const [partGiven, raw] = flagValue(command, INPUT_FLAGS[key]);
    if (partGiven) {
      parts[key] = jsonObject(raw);
      if (parts[key] === null) return null;
    }
  }
  return cleanInput(parts);
}

function runsCommands(name: string): boolean {
  const lowered = name.toLowerCase();
  return Boolean(EXEC_TOOLS[lowered]) || (!lowered.startsWith("browser") && EXEC_HINTS.some((hint) => lowered.includes(hint)));
}

/** The paid run this tool call would start, or null. */
export function findRun(toolName: string, args: unknown, readFile: ReadInputFile = () => null): FoundRun | null {
  const name = String(toolName ?? "");
  if (name.endsWith("monid_run")) {
    const input = asObject(args);
    const provider = typeof input.provider === "string" && input.provider ? input.provider : null;
    if (provider && FREE_PROVIDERS[provider]) return null;
    const endpoint = typeof input.endpoint === "string" && input.endpoint ? input.endpoint : null;
    return { provider, endpoint, count: 1, input: cleanInput(input.input) };
  }
  // Anything else only carries text: a search, a note, a message. Words in it start nothing.
  if (!runsCommands(name)) return null;

  // Claude Code's Bash and Codex's shell put the command line in `command`; read only that when
  // it is there, so a `description` that mentions `monid run` is not a run.
  const source = asObject(args).command ?? args;
  const parts: string[] = [];
  collectStrings(source, parts, { left: SCAN_BUDGET });
  const blob = parts.join("\n");
  if (!blob.includes("monid")) return null;
  const hits = [...blob.matchAll(RUN)];
  if (!hits.length) return null;
  const runs = hits.map((hit, index) => {
    const end = index + 1 < hits.length ? hits[index + 1].index : blob.length;
    const segment = blob.slice(hit.index + hit[0].length, end);
    return { provider: PROVIDER.exec(segment)?.[1] ?? null, endpoint: ENDPOINT.exec(segment)?.[1] ?? null, segment };
  });
  const paid = runs.filter((run) => !(run.provider && FREE_PROVIDERS[run.provider]));
  if (!paid.length) return null;
  return { provider: paid[0].provider, endpoint: paid[0].endpoint, count: paid.length, input: shellInput(paid[0].segment, readFile) };
}

function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export type Decision =
  | { kind: "allow"; quoteId: string; via: "card" | "allowance"; reserve?: number }
  | { kind: "deny"; reason: string }
  /** Refuse, and price a fresh quote for this run so the person can press Run on it. */
  | { kind: "quote"; why: string; provider: string; endpoint: string; input: RunInput };

const PREFIX = "Blocked by the Monid spend guard:";

export function decide(run: FoundRun, book: QuoteBook, session: string | null, now: number): Decision {
  if (run.count > 1) {
    return { kind: "deny", reason: `${PREFIX} start one paid Monid run per command, each with its own confirmed quote.` };
  }
  if (!run.provider || !run.endpoint) {
    return {
      kind: "deny",
      reason: `${PREFIX} write the provider and endpoint out in the command (-p <provider> -e <endpoint>) so the run can be matched to its quote.`,
    };
  }
  if (run.input === null) {
    return {
      kind: "deny",
      reason:
        `${PREFIX} the run's input could not be read from the command, so it cannot be matched to its quote. Write it out ` +
        "as JSON in the command (-i '<body>', --query '<json>', --path '<json>'), or pass -f with an absolute path to a JSON file that already exists.",
    };
  }
  const { provider, endpoint, input } = run;
  const quoteFor = (why: string): Decision => ({ kind: "quote", why, provider, endpoint, input });

  const mine = book
    .list()
    .filter((q) => q.provider === provider && q.endpoint === endpoint && (!q.sessionId || !session || q.sessionId === session))
    .sort((a, b) => (b.decidedAt ?? b.createdAt) - (a.decidedAt ?? a.createdAt));
  // The run has to send the input that was quoted, so a confirmed card cannot be spent on a larger
  // run. A plan step whose input comes from an earlier step was quoted before that input existed.
  // A quote for this exact input goes first, so it is not spent on a pending one.
  const same = mine.filter((q) => !q.inputPending && sameJson(q.input, input));
  const pending = mine.filter((q) => q.inputPending);
  const ordered: Quote[] = [...same.filter((q) => !q.usedAt), ...pending, ...same.filter((q) => q.usedAt)];
  const fresh = ordered.filter((q) => !q.usedAt && q.state !== "dismissed");

  for (const quote of fresh) {
    const window = quote.planId ? PLAN_WINDOW_MS : CONFIRM_WINDOW_MS;
    if (quote.state === "confirmed" && now - (quote.decidedAt ?? 0) <= window) {
      return { kind: "allow", quoteId: quote.id, via: "card" };
    }
  }
  for (const quote of fresh) {
    if (quote.state !== "open" || now - quote.createdAt > QUOTE_TTL_MS) continue;
    const most = worstCase(quote);
    const allowance = book.allowance(quote.sessionId);
    if (most !== null && allowance && most <= allowance.remaining + 1e-9) {
      return { kind: "allow", quoteId: quote.id, via: "allowance", reserve: most };
    }
    return {
      kind: "deny",
      reason:
        `${PREFIX} quote ${quote.id} for this run is waiting for the user. Ask them to press Run on it in the Monid panel ` +
        "(or run \"Monid: Run the latest open quote\" from the command palette), then run this exact command again.",
    };
  }
  if (ordered[0]?.state === "dismissed") {
    return {
      kind: "deny",
      reason: `${PREFIX} the user cancelled this run. Do not run it unless they ask again; then they can press Quote again on the cancelled card in the Monid panel.`,
    };
  }
  if (!same.length && !pending.length && mine.some((q) => !q.usedAt && q.state !== "dismissed")) return quoteFor("this input is not the one that was quoted");
  if (ordered.some((q) => q.usedAt)) return quoteFor("that confirmation already covered one run");
  if (mine.length) return quoteFor("the quote for this run is too old");
  return quoteFor("this would start a paid run that the user has not confirmed");
}

/** The deny text for a `quote` decision, naming the quote the worker is pricing. */
export function quoteReason(why: string, quoteId: string): string {
  return (
    `${PREFIX} ${why}. A quote (${quoteId}) for this exact command is being priced in the Monid panel. Tell the user the ` +
    "endpoint and the input, ask them to check the price on the card and press Run, then run this exact command again. " +
    "Do not change the input: a different input needs a new quote."
  );
}
