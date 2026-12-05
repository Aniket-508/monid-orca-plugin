// Vendored Monid client. Duplicated intentionally in monid-paseo and monid-orca.
//
// Transport (mirrors hermes-monid-plugin's core.py):
//   - Monid CLI (@monid-ai/cli): free reads (balance, runs list, runs get, inspect, discover)
//     and quote/price checks. Never `monid run` — the spend guard owns running.
//   - Monid hosted MCP (https://mcp.monid.ai/v1, OAuth): agent-facing tools.

export interface MonidConfig {
  baseUrl: string; // api.monid.ai / mcp.monid.ai
  token?: string;
}

export class MonidClient {
  constructor(private config: MonidConfig) {}

  // TODO:
  //   quote(task): Promise<Quote>        -> `monid` CLI quote + price estimate (free)
  //   plan(task): Promise<Quote>         -> `monid plan` (free)
  //   balance(): Promise<Balance>        -> `monid balance`
  //   runs(): Promise<Run[]>             -> `monid runs list`
  //   runStatus(id): Promise<Run>        -> `monid runs get <id>`
  //   discover()/inspect(tool): Promise  -> `monid discover` / `monid inspect` (free)
  //   stopRun(id): Promise<void>         -> `monid runs stop <id>` (only on user click)
}
