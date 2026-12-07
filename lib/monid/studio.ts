// Studio: the same prompt on several generation models. Finds the image or video tools that need
// nothing but a prompt, and the models each prices separately. Free: discover and inspect only.
// Ported from hermes-monid-plugin core.py (studio_options and helpers).

import type { CatalogItem, JsonObject, StudioKind, StudioOption } from "../../shared/contracts";
import { MonidError, type MonidClient } from "./client";
import { estimate } from "./estimate";
import { asObject } from "./json";

const QUERIES: Record<StudioKind, string> = {
  image: "image generation from a text prompt",
  video: "video generation from a text prompt",
};
const PROMPT_KEYS = ["prompt", "text", "text_prompt", "description", "input", "query"];
const PREFER = ["1K", "medium", "720p", "1024x1024", "1024*1024"];
const TOOLS = 6;
const OPTIONS_MAX = 24;
const CACHE_MS = 600_000;

/** A value for a field the studio has to send: the schema's default, a middle option from its
 *  list, or a square size when the schema only gives the shape of one. */
function fieldDefault(spec: JsonObject): unknown {
  if (spec.default !== undefined && spec.default !== null) return spec.default;
  if (Array.isArray(spec.enum) && spec.enum.length) return PREFER.find((choice) => (spec.enum as unknown[]).includes(choice)) ?? spec.enum[0];
  const pattern = String(spec.pattern ?? "");
  if (pattern === String.raw`^\d+x\d+$`) return "1024x1024";
  if (pattern === String.raw`^\d+\*\d+$`) return "1024*1024";
  return null;
}

/** The ways one generation tool can be offered: one per model it prices separately, or one for the
 *  tool. A tool that needs more than a prompt is left out. */
export function optionsFor(detail: CatalogItem): StudioOption[] {
  const body = asObject(asObject(detail.input).body);
  const props = asObject(body.properties);
  const required = (Array.isArray(body.required) ? body.required : []).filter((key): key is string => typeof key === "string" && key in props);
  const promptKey = PROMPT_KEYS.find((key) => key in props && asObject(props[key]).type === "string");
  if (!promptKey || !detail.provider || !detail.endpoint) return [];
  const fixed: JsonObject = {};
  for (const key of required) {
    if (key === promptKey) continue;
    const value = fieldDefault(asObject(props[key]));
    if (value === null) return []; // needs something the studio cannot guess
    fixed[key] = value;
  }
  const duration = asObject(props.duration);
  if (!("duration" in fixed) && Object.keys(duration).length) {
    let value = fieldDefault(duration);
    if (value === null && typeof duration.minimum === "number") value = duration.minimum;
    if (value !== null) fixed.duration = value; // so a per-second price becomes a number
  }
  const price = asObject(detail.price);
  const base = {
    provider: detail.provider,
    providerName: detail.providerName ?? detail.provider,
    endpoint: detail.endpoint,
    promptKey,
    metrics: detail.metrics ? asObject(detail.metrics) : null,
    description: String(detail.description ?? "").slice(0, 160),
  };
  const make = (chosen: JsonObject, label: string): StudioOption => ({
    ...base,
    fixed: chosen,
    label,
    id: `${base.provider}${base.endpoint}#${label}`,
    estimate: estimate(price, { body: { ...chosen, [promptKey]: "x" } }),
  });

  const options: StudioOption[] = [];
  const selectors = (Array.isArray(price.selectors) ? price.selectors : []).map(asObject).filter((s) => (s.in ?? "body") === "body");
  if (price.type === "PER_UNIT_MATRIX" && selectors.length === 1 && String(selectors[0].key) in props) {
    const key = String(selectors[0].key);
    for (const variant of Array.isArray(price.variants) ? price.variants : []) {
      const value = asObject(asObject(variant).when)[key];
      if (typeof value === "string") options.push(make({ ...fixed, [key]: value }, value));
    }
  }
  if (!options.length && price.type === "TIERED") {
    // Tiers chosen by input fields (a model, sometimes with a size): one option per first field's
    // value, taking the first tier listed for it.
    const seen: string[] = [];
    for (const tier of Array.isArray(price.tiers) ? price.tiers : []) {
      const when = asObject(asObject(tier).when);
      const keys = Object.keys(when);
      if (!keys.length || !keys.every((key) => key in props)) continue;
      const head = when[keys[0]];
      if (typeof head !== "string" || seen.includes(head) || seen.length >= 6) continue;
      seen.push(head);
      options.push(make({ ...fixed, ...when }, head));
    }
  }
  if (!options.length) options.push(make(fixed, base.endpoint.replace(/\/+$/, "").split("/").pop() || base.providerName));
  return options;
}

export class Studio {
  private cache = new Map<StudioKind, { at: number; options: StudioOption[] }>();

  constructor(private client: MonidClient) {}

  async options(kind: StudioKind): Promise<StudioOption[]> {
    if (!(kind in QUERIES)) throw new MonidError("BAD_INPUT", "kind is image or video.");
    const hit = this.cache.get(kind);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.options;
    const found = (await this.client.discover(QUERIES[kind], 12)).results;
    const options: StudioOption[] = [];
    const seen = new Set<string>();
    for (const item of found) {
      const key = `${item.provider} ${item.endpoint}`;
      if (seen.has(key) || seen.size >= TOOLS) continue;
      seen.add(key);
      const detail = await this.client.inspect(String(item.provider), String(item.endpoint)).catch(() => null);
      if (detail) options.push(...optionsFor(detail));
    }
    const kept = options.slice(0, OPTIONS_MAX);
    this.cache.set(kind, { at: Date.now(), options: kept });
    return kept;
  }
}
