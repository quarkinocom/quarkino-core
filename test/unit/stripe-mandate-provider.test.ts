import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Stripe adapter's own mandate decisions (#891).
 *
 * ## Why this file exists, and it is the sabotage that produced it
 *
 * `membership-mandate-flow.test.ts` drives the whole purchase → stored card →
 * renewal chain, and it drives it through a FAKE provider registered into the
 * same registry Stripe uses — which is the only honest way to produce a hard
 * decline on demand, and is what every other mandate test here does.
 *
 * 🔴 The consequence is that the fake's behaviour stands in for the real
 * adapter's, and the adapter's own guard is then invisible. Deleting
 *
 * ```ts
 * if (method.setupFutureUsage === null) return null;
 * ```
 *
 * from `stripe.provider.ts` left **thirty** tests green, including every
 * scenario about not storing a card nobody asked for. That one line is what
 * stops a real Stripe token being stored for a payment the customer never
 * agreed to reuse — a token that is real, looks right on the account screen,
 * and answers `authentication_required` on every renewal for ever.
 *
 * So the adapter is exercised directly here, with `lib/stripe` mocked at the
 * seam the adapter itself is a thin mapping over.
 */

const stripe = vi.hoisted(() => ({
  retrievePaymentMethodFromIntent: vi.fn(),
  retrievePaymentMethodFromSetupIntent: vi.fn(),
  createPaymentIntent: vi.fn(),
  createSetupIntent: vi.fn(),
  chargeOffSession: vi.fn(),
  detachPaymentMethod: vi.fn(),
  refundPaymentIntent: vi.fn(),
  retrievePaymentIntent: vi.fn(),
  getPublishableKey: vi.fn(() => "pk_test"),
}));
vi.mock("../../src/lib/stripe/stripe.js", () => stripe);

const { stripePaymentProvider } =
  await import("../../src/services/payments/providers/stripe.provider.js");

const AUTHORISE = { providerRef: "pi_1", reference: "ref", currencyCode: "EUR" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stripe.authoriseMandate — what the gateway agreed to, not what we hoped", () => {
  it("🔴 refuses to take a mandate from a payment opened without setup_future_usage", async () => {
    stripe.retrievePaymentMethodFromIntent.mockResolvedValue({
      id: "pm_1",
      brand: "visa",
      last4: "4242",
      status: "succeeded",
      setupFutureUsage: null,
    });

    const result = await stripePaymentProvider.authoriseMandate!(AUTHORISE);
    expect(
      result,
      "a token stored from an ordinary purchase is refused on every renewal for ever",
    ).toBeNull();
  });

  it("takes it when the payment WAS opened for reuse, with Stripe's own two words", async () => {
    // The other half. Without it "returns null" is consistent with an adapter
    // that never returns a mandate at all, which would break the feature and
    // pass the scenario above.
    stripe.retrievePaymentMethodFromIntent.mockResolvedValue({
      id: "pm_2",
      brand: "mastercard",
      last4: "1111",
      status: "succeeded",
      setupFutureUsage: "off_session",
    });

    expect(await stripePaymentProvider.authoriseMandate!(AUTHORISE)).toEqual({
      providerToken: "pm_2",
      displayBrand: "mastercard",
      displayLast4: "1111",
      status: "succeeded",
    });
  });

  it("a SETUP authorisation needs no such check — storing the card is all it was for", async () => {
    stripe.retrievePaymentMethodFromSetupIntent.mockResolvedValue({
      id: "pm_3",
      brand: "visa",
      last4: "0007",
      status: "succeeded",
    });

    expect(
      await stripePaymentProvider.authoriseMandate!({ ...AUTHORISE, source: "setup" }),
    ).toMatchObject({ providerToken: "pm_3", displayLast4: "0007" });
    // And it read the SETUP intent, not the payment one. A `source` the adapter
    // ignored would GET `/payment_intents/seti_…`, which answers 404 at Stripe
    // and nothing here would have noticed.
    expect(stripe.retrievePaymentMethodFromIntent).not.toHaveBeenCalled();
  });
});

describe("stripe.startPayment — the agreement travels with the authorisation", () => {
  beforeEach(() => {
    stripe.createPaymentIntent.mockResolvedValue({
      id: "pi_x",
      clientSecret: "cs",
      status: "requires_payment_method",
    });
  });

  it("🔴 asks Stripe to keep the card usable only when the customer said so", async () => {
    await stripePaymentProvider.startPayment({
      amountMinor: 100,
      currencyCode: "EUR",
      reference: "t1",
      storeMandate: true,
    });
    expect(stripe.createPaymentIntent.mock.calls[0]![0]).toMatchObject({
      setupFutureUsage: "off_session",
    });

    vi.clearAllMocks();
    stripe.createPaymentIntent.mockResolvedValue({ id: "pi_y", clientSecret: "cs", status: "x" });
    await stripePaymentProvider.startPayment({
      amountMinor: 100,
      currencyCode: "EUR",
      reference: "t2",
    });
    expect(stripe.createPaymentIntent.mock.calls[0]![0].setupFutureUsage).toBeUndefined();
  });
});
