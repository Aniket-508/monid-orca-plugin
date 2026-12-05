import type { ModelOption, Quote } from "../../shared/contracts";

// Quote lifecycle: create -> approve -> run, with expiry and an approval token.
export class QuoteEngine {
  // TODO:
  //   estimate(task): Promise<ModelOption[]>   -> price/latency/quality per model
  //   create(task, opts): Promise<Quote>
  //   approve(id): Promise<{ approvalToken: string }>
  //   expire(id): Promise<void>
  getExpiry(quote: Quote): Date {
    return new Date(quote.expiresAt);
  }
}
