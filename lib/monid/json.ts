// Small JSON helpers with no Node imports, so the panel can load the modules that use them.

import type { JsonObject, RunInput } from "../../shared/contracts";

export function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

/** Keep only the three parts `monid run` takes, each a non-empty JSON object. */
export function cleanInput(value: unknown): RunInput {
  const input = asObject(value);
  const out: RunInput = {};
  for (const key of ["body", "queryParams", "pathParams"] as const) {
    const part = input[key];
    if (part && typeof part === "object" && !Array.isArray(part) && Object.keys(part).length) out[key] = part as JsonObject;
  }
  return out;
}
