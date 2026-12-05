// Vendored Monid API client. Duplicated intentionally in monid-paseo and monid-orca.

export interface MonidConfig {
  baseUrl: string;
  token?: string;
}

export class MonidClient {
  constructor(private config: MonidConfig) {}

  // TODO: implement once Monid's REST endpoints are confirmed:
  //   GET  /models        -> pricing + model catalog
  //   POST /quotes        -> create quote
  //   POST /quotes/:id/approve
  //   POST /runs          -> start a run against an approved quote
  //   GET  /runs/:id      -> run status + spend
  //   GET  /balance       -> available/pending + windows
  //   GET  /usage         -> metered usage
  //
  // Fallback: if Monid is MCP-only today, speak MCP over streamable HTTP here.
}
