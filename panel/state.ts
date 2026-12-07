// State and helpers every tab of the panel shares.

import { atom, read, set } from "orca";

import type { Estimate, Overview } from "../shared/contracts";
import { money, priceText } from "../lib/monid/estimate";

export const overview = atom<Overview | null>(null);
export const failure = atom<string | null>(null);
export const busy = atom<string | null>(null);
export const tab = atom("monid.tab", "quotes", { persist: "plugin" });

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function usd(value: number | null | undefined): string {
  if (read(overview)?.hideAmounts) return "••••";
  return value == null ? "–" : money(value);
}

export function price(est: Estimate): string {
  return read(overview)?.hideAmounts ? "••••" : priceText(est);
}

/** Run one worker request, showing what failed instead of throwing. */
export async function attempt<T>(label: string, work: () => Promise<T>): Promise<T | undefined> {
  set(busy, label);
  try {
    const value = await work();
    set(failure, null);
    return value;
  } catch (error) {
    set(failure, message(error));
    return undefined;
  } finally {
    set(busy, null);
  }
}
