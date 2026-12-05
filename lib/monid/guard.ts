import type { GuardPolicy } from "../../shared/contracts";

export type GuardDecision = "allow" | "deny" | "needs-approval";

export interface GuardContext {
  budgetSpent: number;
  budgetLimit?: number;
  quoteApproved: boolean;
  action?: unknown;
}

// Spend guard: enforce per-run / per-chat / daily caps and quote approval.
// Enforced server-side where possible; the plugin hook is the last line of defense.
export class Guard {
  constructor(private policy: GuardPolicy) {}

  check(ctx: GuardContext): GuardDecision {
    // TODO: implement against policy.maxPerRun / maxPerChat / dailyCap / requireApproval.
    throw new Error("Not implemented");
  }
}
