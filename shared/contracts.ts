// Shared Monid contract types, used by both the panel and the worker.
// Convert to Zod schemas for validation once the shapes are final.

export interface Money {
  amount: string;
  currency: string;
}

export interface ModelOption {
  id: string;
  provider: string;
  model: string;
  estimate: Money;
  latencyMs?: number;
  qualityScore?: number;
}

export interface Quote {
  id: string;
  task: string;
  options: ModelOption[];
  selected?: ModelOption;
  maxSpend: Money;
  status: "pending" | "approved" | "rejected" | "expired";
  expiresAt: string;
}

export interface Run {
  id: string;
  quoteId: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  spent: Money;
}

export interface BalanceWindow {
  id: string;
  label: string;
  used: Money;
  limit: Money;
  resetsAt?: string;
}

export interface Balance {
  available: Money;
  pending: Money;
  windows: BalanceWindow[];
}

export interface GuardPolicy {
  maxPerRun?: Money;
  maxPerChat?: Money;
  dailyCap?: Money;
  requireApproval: boolean;
}
