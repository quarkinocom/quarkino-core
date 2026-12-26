/**
 * What the card gateway's client throws: its refusal, or that it did not answer.
 * The message is Stripe's own, for the log of whoever catches it; it is never
 * shown to a payer.
 */
export class StripeError extends Error {
  constructor(
    message: string,
    /** The HTTP status of the answer; null where there was none that could be read. */
    readonly status: number | null,
    /** Stripe's own code for the refusal. */
    readonly code: string | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "StripeError";
  }
}
