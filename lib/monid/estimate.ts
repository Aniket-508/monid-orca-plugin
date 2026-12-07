// What a run should cost, from an endpoint's published price and the exact input.
// Ported from hermes-monid-plugin core.py (estimate, infer_units, _money).

import type { Estimate, JsonObject, RunInput } from "../../shared/contracts";
import { asObject } from "./json";

/** Input fields that usually cap how many results an endpoint returns, most specific first. */
const LIMIT_KEYS = [
  "maxItems",
  "max_items",
  "maxResults",
  "max_results",
  "resultsLimit",
  "results_limit",
  "maxPosts",
  "max_posts",
  "limit",
  "count",
  "num",
  "top_k",
  "topK",
];

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isPosInt = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

function amount(price: unknown): number | null {
  const value = asObject(asObject(price).amount).value;
  return isNum(value) ? value : null;
}

const PART_KEYS: Record<string, keyof RunInput> = {
  body: "body",
  query: "queryParams",
  queryParams: "queryParams",
  path: "pathParams",
  pathParams: "pathParams",
};

function part(input: RunInput, where: string): JsonObject {
  return asObject(input[PART_KEYS[where] ?? "body"]);
}

/** Best guess at the most results this input can return: a limit field times the queries sent.
 *  Many endpoints apply the limit per query, so three search terms with a limit of 10 can bill 30. */
export function inferUnits(input: RunInput): number | null {
  const parts = [part(input, "body"), part(input, "queryParams")];
  let limit: number | null = null;
  outer: for (const p of parts) {
    for (const key of LIMIT_KEYS) {
      if (isPosInt(p[key])) {
        limit = p[key] as number;
        break outer;
      }
    }
  }
  if (!limit) return null;
  let queries = 1;
  for (const p of parts) {
    for (const value of Object.values(p)) {
      if (Array.isArray(value) && value.length > 1 && value.every((v) => typeof v === "string")) {
        queries = Math.max(queries, value.length);
      }
    }
  }
  return limit * queries;
}

/** How many of a billed unit this input asks for, when the input says: seconds of video, a number
 *  of images. Tokens and anything else are only known after the run. */
function unitsFromInput(unit: string, input: RunInput): number | null {
  const body = part(input, "body");
  const singular = unit.replace(/s$/, "");
  const keys = singular === "second" ? ["duration", "seconds", "length"] : singular === "image" ? ["n", "num_images", "count"] : null;
  if (!keys) return null;
  for (const key of keys) {
    let value = body[key];
    if (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) value = Number(value);
    if (isNum(value) && value > 0) return value;
  }
  return singular === "image" ? 1 : null;
}

export function money(value: number): string {
  if (value === 0) return "$0";
  if (value >= 1) return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  let text = value.toFixed(5).replace(/0+$/, "");
  if ((text.split(".")[1] ?? "").length < 2) text = value.toFixed(2);
  return `$${text}`;
}

const round6 = (v: number | null) => (v === null ? null : Math.round(v * 1e6) / 1e6);

export function estimate(priceValue: unknown, input: RunInput, maxResults?: number | null): Estimate {
  const price = asObject(priceValue);
  const kind = String(price.type ?? "");
  const base = amount(price);
  const notes = (Array.isArray(price.notes) ? price.notes : []).filter((n): n is string => typeof n === "string").slice(0, 4);
  const currency = String(asObject(price.amount).currency ?? "USD");

  const out = (low: number | null, high: number | null, exact: boolean, basis: string, extra: Partial<Estimate> = {}): Estimate => ({
    type: kind,
    min: round6(low),
    max: round6(high),
    exact,
    basis,
    currency,
    notes,
    ...extra,
  });

  if (kind === "PER_CALL" && base !== null) return out(base, base, true, `${money(base)} per call`);

  if (kind === "PER_RESULT" && base !== null) {
    const units = isPosInt(maxResults) ? maxResults : inferUnits(input);
    const flat = amount({ amount: price.flatFee }) ?? 0;
    const each = `${money(base)} per result${flat ? ` plus ${money(flat)} per call` : ""}`;
    if (units) return out(flat, flat + base * units, false, `${each}, up to ${units} results`, { unitPrice: base, units });
    return out(null, null, false, `${each}, and this input sets no limit on results`, { unitPrice: base });
  }

  if (kind === "PER_UNIT_MATRIX") {
    const selectors = (Array.isArray(price.selectors) ? price.selectors : []).map(asObject).filter((s) => s.key);
    const variants = (Array.isArray(price.variants) ? price.variants : []).map(asObject);
    const chosen: JsonObject = {};
    for (const s of selectors) chosen[String(s.key)] = part(input, String(s.in ?? "body"))[String(s.key)];
    // Monid writes `false` for "this field is not set": the variant that applies by default.
    const fits = (key: string, wanted: unknown) => (wanted === false ? chosen[key] == null : chosen[key] === wanted);
    for (const variant of variants) {
      const when = asObject(variant.when);
      const entries = Object.entries(when);
      if (entries.length && entries.every(([k, v]) => fits(k, v))) {
        const inner = estimate(variant.price, input, maxResults);
        const picked = selectors
          .map((s) => `${s.label ?? s.key}: ${chosen[String(s.key)] != null ? String(chosen[String(s.key)]) : "default"}`)
          .join(", ");
        return { ...inner, type: kind, basis: `${inner.basis} (${picked})`, notes: notes.length ? notes : inner.notes };
      }
    }
    const amounts = variants.map((v) => amount(v.price)).filter((a): a is number => a !== null);
    const labels = selectors.map((s) => String(s.label ?? s.key)).join(", ") || "the input";
    if (amounts.length) {
      const listed = base !== null ? `; listed at ${money(base)}` : "";
      return out(Math.min(...amounts), Math.max(...amounts), false, `Depends on ${labels}, which this input does not set${listed}`);
    }
    return out(base, base, false, `Depends on ${labels}`);
  }

  if (kind === "PER_UNIT" && base !== null) {
    const per = isNum(price.per) && price.per ? price.per : 1;
    const unit = String(price.unit ?? "unit");
    const rate = per === 1 ? `${money(base)} per ${unit}` : `${money(base)} per ${per.toLocaleString("en-US")} ${unit}s`;
    const units = unitsFromInput(unit, input);
    if (units !== null) {
      const cost = (base * units) / per;
      return out(cost, cost, false, `${rate}, ${units} ${unit}${units === 1 ? "" : "s"}`, { unitPrice: base, units });
    }
    return out(null, null, false, `${rate}, billed on what the run uses`, { unitPrice: base });
  }

  if (kind === "TIERED") {
    const def = price.default && typeof price.default === "object" ? price.default : null;
    const body = part(input, "body");
    const parts: string[] = [];
    let low = 0;
    let openEnded = false;
    let fixed = true;
    if (def) {
      const first = estimate(def, input, maxResults);
      fixed = fixed && first.exact;
      parts.push(first.basis);
      if (first.min === null) openEnded = true;
      else low += first.min;
    } else if (base) {
      parts.push(`${money(base)} per call`);
      low += base;
    }
    let counted = false;
    for (const tierValue of Array.isArray(price.tiers) ? price.tiers : []) {
      const tier = asObject(tierValue);
      if (!tier.price || typeof tier.price !== "object") continue;
      const when = tier.when && typeof tier.when === "object" ? asObject(tier.when) : null;
      if (when && !Object.entries(when).every(([k, v]) => body[k] === v)) continue; // a tier for another setting
      const label = String(tier.label ?? asObject(tier.selector).label ?? "extra");
      const inner = estimate(tier.price, input, maxResults);
      // A tier chosen by the input (a model, a resolution) is the run's own price, and so is a
      // per-unit tier the input fixes (one image). Tiers read off the result afterwards may or may
      // not be charged.
      const chosen = when !== null || asObject(tier.price).type === "PER_UNIT";
      if (chosen && !counted && inner.min !== null && !label.toLowerCase().startsWith("input")) {
        low += inner.min;
        counted = true;
        fixed = fixed && inner.exact;
        parts.push(`${label}: ${inner.basis}`);
      } else {
        openEnded = true;
        parts.push(`${label}: ${inner.basis.split(",")[0]}`);
      }
    }
    if (!parts.length) return out(null, null, false, "This endpoint did not report a price");
    const basis = parts.slice(0, 3).join("; ") + (parts.length > 3 ? "; and more" : "");
    if (openEnded) return out(low > 0 ? low : null, null, false, basis);
    return out(low, low, fixed, basis);
  }

  if (base !== null) return out(base, null, false, `From ${money(base)}; the final price depends on the run`);
  return out(null, null, false, "This endpoint did not report a price");
}

/** A price as one short phrase: "$0.05", "up to $0.30", "from $0.01", "an open-ended amount". */
export function priceText(est: Estimate): string {
  const { min, max } = est;
  if (max !== null && (est.exact || min === max)) return money(max);
  if (max !== null) return `up to ${money(max)}`;
  if (min !== null) return `from ${money(min)}`;
  return "an open-ended amount";
}
