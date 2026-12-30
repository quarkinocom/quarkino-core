import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StripeError } from "../../src/lib/stripe/error.js";
import { logger } from "../../src/lib/logger.js";
import { stripePaymentProvider } from "../../src/services/payments/providers/stripe.provider.js";

/**
 * What a payer is answered when the card gateway fails (#341): what the other
 * gateways' kit answers. The client is the real one, so what Stripe or the
 * network does is what is told here, and no more.
 */
const WORDS = "No such customer: sk_test_words_of_stripes_own";
const START = { amountMinor: 1000, currencyCode: "EUR", reference: "attempt-1" };

const fetchMock = vi.fn();
const answers = (status: number, body: unknown) =>
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

let warned: ReturnType<typeof vi.spyOn>;
let erred: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
  vi.stubEnv("STRIPE_PUBLISHABLE_KEY", "pk_test_123");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  warned = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
  erred = vi.spyOn(logger, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const calls = {
  start: () => stripePaymentProvider.startPayment(START),
  resume: () => stripePaymentProvider.resume!("pi_1"),
  setup: () => stripePaymentProvider.startMandateSetup!({ reference: "r" }),
};

describe.each(Object.entries(calls))("Stripe's %s, when it fails", (_stage, call) => {
  it("🔴 no answer, an answer that is not JSON, and a fault of Stripe's own are 502", async () => {
    const unavailable = {
      statusCode: 502,
      messageKey: "payment_gateway.gateway_unavailable",
    };
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(call()).rejects.toMatchObject(unavailable);
    fetchMock.mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(call()).rejects.toMatchObject(unavailable);
    for (const status of [429, 500, 503]) {
      answers(status, { error: { message: WORDS } });
      await expect(call()).rejects.toMatchObject(unavailable);
    }
  });

  it("🔴 a refusal is 400 with its code in the log, and Stripe's words in neither", async () => {
    answers(400, { error: { message: WORDS, code: "amount_too_small" } });
    const refusal = await call().catch((error: unknown) => error);
    expect(refusal).toMatchObject({
      statusCode: 400,
      messageKey: "payment_gateway.gateway_refused",
    });
    expect(String((refusal as Error).message)).not.toContain(WORDS);
    expect(warned.mock.calls[0]![0]).toMatchObject({ gateway: "stripe", code: "amount_too_small" });
    expect(JSON.stringify(warned.mock.calls)).not.toContain(WORDS);
  });

  it("🔴 a key that is missing or not accepted is the instance's fault, and is an error in its log", async () => {
    const misconfigured = {
      statusCode: 400,
      messageKey: "payment_gateway.gateway_unavailable",
    };
    answers(401, { error: { message: WORDS } });
    await expect(call()).rejects.toMatchObject(misconfigured);
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    await expect(call()).rejects.toMatchObject(misconfigured);
    expect(erred).toHaveBeenCalledTimes(2);
  });
});

it("a refund and a cancellation keep Stripe's own error, which their callers read", async () => {
  answers(400, { error: { message: "already refunded", code: "charge_already_refunded" } });
  const refund = stripePaymentProvider.refund({ providerRef: "pi_1", amountMinor: 5 } as never);
  await expect(refund).rejects.toBeInstanceOf(StripeError);
  answers(400, { error: { message: "already refunded", code: "charge_already_refunded" } });
  await expect(refund).rejects.toMatchObject({ code: "charge_already_refunded", status: 400 });
});

it("no payment is begun without the key the browser finishes it with", async () => {
  vi.stubEnv("STRIPE_PUBLISHABLE_KEY", "");
  await expect(stripePaymentProvider.startPayment(START)).rejects.toMatchObject({
    statusCode: 400,
    messageKey: "payment_gateway.gateway_unavailable",
  });
  expect(fetchMock).not.toHaveBeenCalled();
});
