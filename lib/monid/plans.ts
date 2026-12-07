// Several runs quoted as one plan the person confirms with one press. Each step is an ordinary
// quote, so the guard checks every run on its own; the plan only groups them. Ported from
// hermes-monid-plugin core.py (create_plan, plan_view, plan_total, set_plan_state).

import { randomBytes } from "node:crypto";

import type { Plan, PlanStepSpec, PlanTotal, PlanView, Quote, QuoteView } from "../../shared/contracts";
import { MonidError, type MonidClient } from "./client";
import { newQuoteId, priceQuote, type QuoteBook } from "./quotes";

export const PLAN_MAX_STEPS = 6;

const oneLine = (value: unknown, max: number) =>
  String(value ?? "")
    .replace(/[\x00-\x1f]+/g, " ")
    .trim()
    .slice(0, max);

/** Price every step and store the plan. Free: inspect and balance only. */
export async function createPlan(
  client: MonidClient,
  book: QuoteBook,
  args: { steps: unknown; sessionId: string | null; layout?: string; title?: unknown; now: number },
): Promise<Plan> {
  const steps = args.steps;
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > PLAN_MAX_STEPS) {
    throw new MonidError("BAD_INPUT", `A plan has between 2 and ${PLAN_MAX_STEPS} steps.`);
  }
  const planId = `p_${randomBytes(6).toString("hex")}`;
  const quotes: Quote[] = [];
  for (const [index, raw] of steps.entries()) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new MonidError("BAD_INPUT", `Step ${index + 1} is not an object.`);
    const step = raw as PlanStepSpec;
    const maxResults = Number.isInteger(step.max_results) && (step.max_results as number) > 0 ? step.max_results : null;
    try {
      const quote = await priceQuote(client, {
        id: newQuoteId(),
        provider: oneLine(step.provider, 80),
        endpoint: oneLine(step.endpoint, 300),
        input: step.input,
        maxResults,
        sessionId: args.sessionId,
        now: args.now,
      });
      quotes.push({ ...quote, planId, step: index, label: oneLine(step.label, 80), inputPending: step.input_pending === true });
    } catch (error) {
      if (error instanceof MonidError) throw new MonidError(error.code, `Step ${index + 1}: ${error.message}`);
      throw error;
    }
  }
  const plan: Plan = {
    id: planId,
    createdAt: args.now,
    sessionId: args.sessionId,
    layout: args.layout === "compare" ? "compare" : "steps",
    title: oneLine(args.title, 100),
    steps: quotes.map((q) => q.id),
  };
  book.add(quotes, plan);
  return plan;
}

/** The plan's price: the sum of its steps, exact only when every step is. */
export function planTotal(quotes: Quote[]): PlanTotal {
  const lows = quotes.map((q) => q.estimate.min);
  const highs = quotes.map((q) => q.estimate.max);
  const sum = (values: (number | null)[]) => (values.every((v) => v !== null) ? values.reduce<number>((a, v) => a + (v ?? 0), 0) : null);
  return { min: sum(lows), max: sum(highs), exact: quotes.every((q) => q.estimate.exact) };
}

export function setPlanState(book: QuoteBook, planId: string, state: "confirmed" | "dismissed"): Plan | undefined {
  const plan = book.plan(planId);
  for (const id of plan?.steps ?? []) book.setState(id, state);
  return plan;
}

export async function planView(book: QuoteBook, client: MonidClient, planId: string): Promise<PlanView | null> {
  const plan = book.plan(planId);
  if (!plan) return null;
  const quotes = (await Promise.all(plan.steps.map((id) => book.view(id, client)))).filter((q): q is QuoteView => q !== null);
  if (!quotes.length) return null;
  const states = new Set(quotes.map((q) => q.state));
  const state = states.size === 1 && states.has("dismissed") ? "dismissed" : states.size === 1 && states.has("open") ? "open" : "confirmed";
  return {
    ...plan,
    quotes,
    state,
    expired: state === "open" && quotes.every((q) => q.expired),
    total: planTotal(quotes),
    balance: quotes[0].balanceAtQuote,
  };
}
