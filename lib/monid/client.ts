// The Monid CLI (@monid-ai/cli) for calls that cost nothing: balance, runs, inspect, discover,
// and stopping a run the person asked to stop. A paid run is never started from here: `monid run`
// stays in the agent's turn, after the person said yes, and the spend guard checks it.
//
// The CLI holds the API key in its own config. This module never reads, stores or prints it.

import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { CatalogItem, JsonObject, RunSummary, Wallet } from "../../shared/contracts";
import { asObject } from "./json";

export const CLI_TIMEOUT_MS = 25_000;
export const TERMINAL: Record<string, true> = { COMPLETED: true, FAILED: true, BLOCKED: true, STOPPED: true, TIMED_OUT: true };

const PROVIDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const ENDPOINT = /^\/[^\s\x00-\x1f]{0,299}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

export class MonidError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
  toJSON(): { code: string; message: string } {
    return { code: this.code, message: this.message };
  }
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** Runs one executable with arguments; replaced in tests. */
export type Exec = (file: string, args: string[], env: Record<string, string>, timeoutMs: number) => Promise<ExecResult>;
const nodeExec: Exec = (file, args, env, timeoutMs) => {
  const { promise, resolve } = Promise.withResolvers<ExecResult>();
  const child = execFile(file, args, { env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    const failed = error as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
    if (failed && typeof failed.code === "string") {
      resolve({ code: null, stdout: "", stderr: `Could not start the monid CLI: ${failed.message}`, timedOut: false });
      return;
    }
    resolve({
      code: failed ? (typeof failed.code === "number" ? failed.code : 1) : 0,
      stdout: String(stdout ?? ""),
      stderr: String(stderr ?? ""),
      timedOut: Boolean(failed?.killed),
    });
  });
  child.stdin?.end();
  return promise;
};

function searchPath(): string {
  const home = homedir();
  const extra = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".volta", "bin"),
    join(home, ".bun", "bin"),
  ];
  const parts = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  return [...parts, ...extra.filter((p) => !parts.includes(p))].join(delimiter);
}

// Orca's own environment holds the person's provider keys, and the monid CLI is a vendor package
// this plugin does not own, so it gets only what it needs to start and to find its own key.
const ENV_KEYS = ["HOME", "LANG", "XDG_CONFIG_HOME"];
const ENV_KEYS_WINDOWS = ["USERPROFILE", "APPDATA", "SYSTEMROOT"];

function cliEnv(): Record<string, string> {
  const keys = process.platform === "win32" ? [...ENV_KEYS, ...ENV_KEYS_WINDOWS] : ENV_KEYS;
  const env: Record<string, string> = {};
  for (const key of keys) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  env.PATH = searchPath();
  env.NO_COLOR = "1";
  return env;
}

function executable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The monid executable: the configured path when one is set (and nothing else), else PATH. */
export function findCli(configured?: string): string | null {
  if (configured) return executable(configured) ? configured : null;
  const names = process.platform === "win32" ? ["monid.cmd", "monid.exe", "monid"] : ["monid"];
  for (const dir of searchPath().split(delimiter)) {
    for (const name of names) {
      const candidate = join(dir, name);
      if (executable(candidate)) return candidate;
    }
  }
  return null;
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Last run times seen per `provider endpoint`, filled in when an answer carries none. */
export type RunTimes = Record<string, { p50: number; p95?: number }>;

export interface ClientOptions {
  cliPath?: () => string | undefined;
  exec?: Exec;
  /** Called with the run-times map after it changed, to persist it. */
  onTimes?: (times: RunTimes) => void;
  times?: RunTimes;
}

const TIMES_MAX = 600;

export class MonidClient {
  private cache = new Map<string, { at: number; value: unknown }>();
  private exec: Exec;
  readonly times: RunTimes;

  constructor(private options: ClientOptions = {}) {
    this.exec = options.exec ?? nodeExec;
    this.times = options.times ?? {};
  }

  path(): string | null {
    return findCli(this.options.cliPath?.() || undefined);
  }

  /** Run `monid <args> --json` and return the parsed output. */
  async cli(args: string[], timeoutMs = CLI_TIMEOUT_MS): Promise<unknown> {
    const exe = this.path();
    if (!exe) throw new MonidError("CLI_MISSING", "The monid CLI is not installed.");
    const done = await this.exec(exe, [...args, "--json"], cliEnv(), timeoutMs);
    if (done.timedOut) throw new MonidError("TIMEOUT", "Monid did not answer in time.");
    const text = done.stdout.trim();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    const err = asObject(asObject(data).error);
    if (Object.keys(err).length) {
      throw new MonidError(String(err.code ?? "ERROR"), String(err.message ?? "Monid returned an error."));
    }
    if (done.code !== 0 || data === null) {
      const lines = (done.stderr || text).trim().split(/\r?\n/);
      const message = lines.length && lines[lines.length - 1] ? lines[lines.length - 1].slice(0, 300) : "The monid CLI failed.";
      const lowered = message.toLowerCase();
      const code = /api key|unauthorized|401/.test(lowered) ? "NO_KEY" : "CLI_FAILED";
      throw new MonidError(code, message);
    }
    return data;
  }

  private async cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
    const value = await load();
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  version(): Promise<string | null> {
    return this.cached("version", 300_000, async () => {
      const exe = this.path();
      if (!exe) return null;
      const done = await this.exec(exe, ["--version"], cliEnv(), 10_000);
      return /\d+\.\d+\.\d+/.exec(done.stdout)?.[0] ?? null;
    });
  }

  async balance(maxAgeMs = 4_000): Promise<Wallet> {
    const data = asObject(await this.cached("balance", maxAgeMs, () => this.cli(["balance"])));
    const balance = asObject(data.balance);
    const held = asObject(data.held);
    return {
      balance: isNumber(balance.value) ? balance.value : null,
      held: isNumber(held.value) ? held.value : null,
      currency: typeof balance.currency === "string" ? balance.currency : "USD",
    };
  }

  async runs(limit = 20, maxAgeMs = 2_000): Promise<RunSummary[]> {
    const n = Math.max(1, Math.min(Math.trunc(limit), 50));
    const data = asObject(await this.cached(`runs:${n}`, maxAgeMs, () => this.cli(["runs", "list", "-l", String(n)])));
    return (Array.isArray(data.items) ? data.items : []).filter((r): r is RunSummary => !!r && typeof r === "object");
  }

  runDetail(runId: string): Promise<JsonObject> {
    if (!RUN_ID.test(runId ?? "")) throw new MonidError("BAD_INPUT", "That is not a run id.");
    return this.cli(["runs", "get", "-r", runId]).then(asObject);
  }

  stopRun(runId: string): Promise<JsonObject> {
    if (!RUN_ID.test(runId ?? "")) throw new MonidError("BAD_INPUT", "That is not a run id.");
    return this.cli(["runs", "stop", "-r", runId]).then(asObject);
  }

  async inspect(provider: string, endpoint: string): Promise<CatalogItem> {
    if (!PROVIDER.test(provider ?? "")) throw new MonidError("BAD_INPUT", "provider must be the provider slug from monid discover.");
    if (!ENDPOINT.test(endpoint ?? "")) {
      throw new MonidError("BAD_INPUT", "endpoint must be the path from monid discover, starting with '/'.");
    }
    const detail = asObject(
      await this.cached(`inspect:${provider}:${endpoint}`, 60_000, () => this.cli(["inspect", "-p", provider, "-e", endpoint])),
    ) as CatalogItem;
    this.rememberTimes([detail]);
    return detail;
  }

  async discover(query: string, limit = 24): Promise<{ query: string; results: CatalogItem[] }> {
    const text = String(query ?? "")
      .replace(/[\x00-\x1f]+/g, " ")
      .trim()
      .replace(/^-+/, "")
      .trim()
      .slice(0, 200);
    if (!text) throw new MonidError("BAD_INPUT", "Type what you are looking for.");
    const n = Math.max(1, Math.min(Math.trunc(limit), 50));
    const found = asObject(
      await this.cached(`discover:${n}:${text.toLowerCase()}`, 120_000, () => this.cli(["discover", "-q", text, "-l", String(n)])),
    );
    const results = (Array.isArray(found.results) ? found.results : []).filter(
      (r): r is CatalogItem => !!r && typeof r === "object" && !Array.isArray(r),
    );
    this.rememberTimes(results);
    return { query: typeof found.query === "string" ? found.query : text, results };
  }

  /** Monid's answers sometimes come back without run times, and a moment later with them. Keep the
   *  last times seen for an endpoint and fill them in when an answer has none. */
  rememberTimes(items: CatalogItem[]): void {
    let changed = false;
    for (const item of items) {
      if (!item.provider || !item.endpoint) continue;
      const key = `${item.provider} ${item.endpoint}`;
      const metrics = asObject(item.metrics);
      const times = asObject(metrics.runTimeMs);
      if (isNumber(times.p50)) {
        const next = { p50: times.p50, ...(isNumber(times.p95) ? { p95: times.p95 } : {}) };
        const known = this.times[key];
        if (!known || known.p50 !== next.p50 || known.p95 !== next.p95) {
          this.times[key] = next;
          changed = true;
        }
      } else if (this.times[key]) {
        item.metrics = { ...metrics, runTimeMs: this.times[key] };
      }
    }
    if (!changed) return;
    const keys = Object.keys(this.times);
    for (const key of keys.slice(0, Math.max(0, keys.length - TIMES_MAX))) delete this.times[key];
    this.options.onTimes?.(this.times);
  }
}
