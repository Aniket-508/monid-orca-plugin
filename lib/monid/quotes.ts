// Price quotes and per-terminal allowances, kept in the plugin's own storage so a card in the panel,
// the guard and the agent see the same numbers. Ported from hermes-monid-plugin core.py.

import { randomBytes } from "node:crypto";

import type { Allowance, AllowanceView, CatalogItem, Plan, Quote, QuoteState, QuoteView, RunInput, RunSummary } from "../../shared/contracts";
import { MonidError, TERMINAL, type MonidClient } from "./client";
import { asObject, cleanInput } from "./json";
import { estimate } from "./estimate";

export const QUOTE_TTL_MS = 30 * 60_000; // an open quote older than this can no longer be confirmed
const QUOTE_KEEP_MS = 7 * 24 * 3_600_000;
const QUOTE_KEEP_MAX = 300;
export const ALLOWANCE_MAX = 5;
const ALLOWANCE_TTL_MS = 24 * 3_600_000;
const INPUT_MAX_CHARS = 20_000;

export type BookData = { quotes: Record<string, Quote>; allowances: Record<string, Allowance>; plans: Record<string, Plan> };

export function newQuoteId(): string {
  return `q_${randomBytes(6).toString("hex")}`;
}

/** The most a quoted run can cost, or null when that has no ceiling. */
export function worstCase(quote: Quote): number | null {
  return quote.estimate.max;
}

const costOf = (run: RunSummary): number => (typeof run.cost?.value === "number" ? run.cost.value : 0);

function epoch(stamp: unknown): number | null {
  if (typeof stamp !== "string") return null;
  const ms = Date.parse(stamp);
  return Number.isNaN(ms) ? null : ms;
}

export class QuoteBook {
  constructor(
    readonly data: BookData,
    private save: (data: BookData) => void,
    private now: () => number = Date.now,
  ) {}

  list(): Quote[] {
    return Object.values(this.data.quotes);
  }

  get(id: string): Quote | undefined {
    return this.data.quotes[id];
  }

  /** Store quotes (and the plan grouping them), dropping quotes past a week or beyond the newest
   *  300, and plans left with none of their steps. */
  add(quotes: Quote[], plan?: Plan): void {
    for (const quote of quotes) this.data.quotes[quote.id] = quote;
    if (plan) this.data.plans[plan.id] = plan;
    const cutoff = this.now() - QUOTE_KEEP_MS;
    const newest = this.list().sort((a, b) => b.createdAt - a.createdAt);
    newest.forEach((q, index) => {
      if (index >= QUOTE_KEEP_MAX || q.createdAt < cutoff) delete this.data.quotes[q.id];
    });
    for (const kept of Object.values(this.data.plans)) {
      if (!kept.steps.some((id) => this.data.quotes[id])) delete this.data.plans[kept.id];
    }
    this.save(this.data);
  }

  plan(id: string): Plan | undefined {
    return this.data.plans[id];
  }

  update(id: string, patch: Partial<Quote>, remove: (keyof Quote)[] = []): Quote | undefined {
    const quote = this.data.quotes[id];
    if (!quote) return undefined;
    Object.assign(quote, patch);
    for (const key of remove) delete quote[key];
    this.save(this.data);
    return quote;
  }

  setState(id: string, state: Exclude<QuoteState, "open">): Quote | undefined {
    const quote = this.data.quotes[id];
    if (!quote) return undefined;
    if (quote.state === "open") return this.update(id, { state, decidedAt: this.now() });
    return quote;
  }

  /** The newest open quote that can still be confirmed. */
  latestOpen(): Quote | undefined {
    const now = this.now();
    return this.list()
      .filter((q) => q.state === "open" && !q.usedAt && now - q.createdAt <= QUOTE_TTL_MS)
      .sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  // -- Allowances: "do not ask me under this much, in this terminal" --------------------------

  private liveAllowances(): Record<string, Allowance> {
    const now = this.now();
    const live: Record<string, Allowance> = {};
    for (const [session, entry] of Object.entries(this.data.allowances)) {
      if (now - entry.setAt <= ALLOWANCE_TTL_MS) live[session] = entry;
    }
    return live;
  }

  allowance(session: string | null): AllowanceView | null {
    const entry = session ? this.liveAllowances()[session] : undefined;
    return entry ? { ...entry, spent: Math.max(0, entry.spent), remaining: Math.max(0, entry.limit - entry.spent) } : null;
  }

  allowances(): Record<string, AllowanceView> {
    const out: Record<string, AllowanceView> = {};
    for (const session of Object.keys(this.liveAllowances())) out[session] = this.allowance(session)!;
    return out;
  }

  /** Set, replace or (with 0) clear the amount a terminal may spend without asking. */
  setAllowance(session: string | null, limit: unknown): AllowanceView | null {
    if (!session) throw new MonidError("BAD_INPUT", "This quote is not tied to an agent terminal, so it cannot carry an allowance.");
    if (typeof limit !== "number" || !Number.isFinite(limit) || limit < 0 || limit > ALLOWANCE_MAX) {
      throw new MonidError("BAD_INPUT", `An allowance is an amount between $0 and $${ALLOWANCE_MAX}.`);
    }
    const live = this.liveAllowances();
    if (limit === 0) delete live[session];
    else live[session] = { limit, spent: 0, setAt: this.now(), runs: 0 };
    this.data.allowances = live;
    this.save(this.data);
    return this.allowance(session);
  }

  charge(session: string, amount: number, runs = 0): void {
    const entry = this.liveAllowances()[session];
    if (!entry) return;
    entry.spent = Math.max(0, entry.spent + amount);
    entry.runs = Math.max(0, entry.runs + runs);
    this.save(this.data);
  }

  /** Once a quoted run has finished, record what it was charged. A run let through on an
   *  allowance had its worst case set aside; this swaps that for the real amount. */
  settle(recent: RunSummary[]): boolean {
    const byId = new Map(recent.map((run) => [run.runId, run]));
    let changed = false;
    for (const quote of this.list()) {
      if (quote.charged !== undefined || !quote.runId) continue;
      const run = byId.get(quote.runId);
      if (!run || !TERMINAL[String(run.status)]) continue;
      const cost = costOf(run);
      quote.charged = cost;
      if (quote.usedVia === "allowance" && quote.sessionId && quote.reserved !== undefined) {
        const entry = this.liveAllowances()[quote.sessionId];
        if (entry) entry.spent = Math.max(0, entry.spent + cost - quote.reserved);
      }
      changed = true;
    }
    if (changed) this.save(this.data);
    return changed;
  }

  private claimedRunIds(except: string): Set<string> {
    return new Set(this.list().flatMap((q) => (q.id !== except && q.runId ? [q.runId] : [])));
  }

  /** A quote as the card shows it: whether it can still be confirmed, and the run it led to once
   *  that run exists. */
  async view(id: string, client: MonidClient): Promise<QuoteView | null> {
    const quote = this.get(id);
    if (!quote) return null;
    const now = this.now();
    let run: RunSummary | null = null;
    if (quote.state === "confirmed") {
      const recent = await client.runs(20).catch(() => [] as RunSummary[]);
      if (quote.runId) {
        run = recent.find((r) => r.runId === quote.runId) ?? null;
      } else {
        const taken = this.claimedRunIds(id);
        const since = (quote.usedAt ?? quote.decidedAt ?? quote.createdAt) - 5_000;
        let candidates = recent.filter(
          (r) =>
            r.provider === quote.provider &&
            r.endpoint === quote.endpoint &&
            r.runId &&
            !taken.has(r.runId) &&
            (epoch(r.createdAt) ?? 0) >= since,
        );
        if (candidates.length > 1 && Object.keys(quote.input).length && !quote.inputPending) {
          // Two quotes can call the same endpoint; the run sent this quote's input is this one's.
          for (const candidate of [...candidates].sort((a, b) => (epoch(a.createdAt) ?? 0) - (epoch(b.createdAt) ?? 0)).slice(0, 6)) {
            const detail = await client.runDetail(String(candidate.runId)).catch(() => null);
            if (detail && JSON.stringify(cleanInput(detail.input)) === JSON.stringify(quote.input)) {
              candidates = [candidate];
              break;
            }
          }
        }
        run = candidates.sort((a, b) => (epoch(a.createdAt) ?? 0) - (epoch(b.createdAt) ?? 0))[0] ?? null;
        if (run?.runId) this.update(id, { runId: run.runId });
      }
    }
    return {
      ...quote,
      expired: quote.state === "open" && now - quote.createdAt > QUOTE_TTL_MS,
      run,
      allowance: this.allowance(quote.sessionId),
      canAllow: Boolean(quote.sessionId),
    };
  }
}

/** Price `input` on `provider endpoint` and build the quote. Free: inspect and balance only. */
export async function priceQuote(
  client: MonidClient,
  args: { id: string; provider: string; endpoint: string; input: unknown; maxResults?: number | null; sessionId: string | null; now: number },
): Promise<Quote> {
  const detail: CatalogItem = await client.inspect(args.provider, args.endpoint);
  const payload: RunInput = cleanInput(args.input);
  if (JSON.stringify(payload).length > INPUT_MAX_CHARS) {
    throw new MonidError("BAD_INPUT", "The input is too large to quote. Write it to a file and describe it instead.");
  }
  const wallet = await client.balance().catch(() => null);
  return {
    id: args.id,
    createdAt: args.now,
    provider: detail.provider ?? args.provider,
    providerName: detail.providerName ?? detail.provider ?? args.provider,
    endpoint: detail.endpoint ?? args.endpoint,
    description: String(detail.description ?? "").slice(0, 300),
    method: typeof detail.method === "string" ? detail.method : null,
    docUrl: typeof detail.docUrl === "string" ? detail.docUrl : null,
    input: payload,
    price: detail.price ? asObject(detail.price) : null,
    estimate: estimate(detail.price, payload, args.maxResults),
    metrics: detail.metrics ? asObject(detail.metrics) : null,
    balanceAtQuote: wallet?.balance ?? null,
    state: "open",
    runId: null,
    sessionId: args.sessionId,
  };
}
