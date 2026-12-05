import type { Money } from "../../shared/contracts";

// Usage metering: record spend per run/chat, roll up budgets, feed the guard and UI.
export class Meter {
  record(runId: string, spent: Money): void {
    // TODO: append to local usage store, reconcile with Monid /usage.
  }

  totalForChat(chatId: string): Money {
    // TODO
    throw new Error("Not implemented");
  }
}
