import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  constructWebhookEvent,
  createPaymentIntent,
  createSetupIntent,
  getPublishableKey,
  refundPaymentIntent,
  retrievePaymentIntent,
  retrievePaymentMethodFromIntent,
} from "../../src/lib/stripe/stripe.js";

// Unit tests for the dependency-free Stripe client — the payment surface was
// only exercised through service mocks before.

const SECRET = "whsec_test_secret";

function signed(body: string, secret = SECRET, t = Math.floor(Date.now() / 1000)): string {
  const sig = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${sig}`;
}

describe("constructWebhookEvent (signature verification)", () => {
  const body = JSON.stringify({
    id: "evt_1",
    type: "payment_intent.succeeded",
    data: { object: {} },
  });

  it("accepts a correctly signed payload and returns the parsed event", () => {
    const event = constructWebhookEvent(body, signed(body), SECRET);
    expect(event).toMatchObject({ id: "evt_1", type: "payment_intent.succeeded" });
  });

  it("rejects a malformed signature header", () => {
    expect(() => constructWebhookEvent(body, "garbage", SECRET)).toThrow();
    expect(() => constructWebhookEvent(body, "t=123", SECRET)).toThrow(); // no v1
  });

  it("rejects a timestamp outside tolerance (replay protection)", () => {
    const old = Math.floor(Date.now() / 1000) - 10_000;
    expect(() => constructWebhookEvent(body, signed(body, SECRET, old), SECRET)).toThrow(
      /tolerance/,
    );
  });

  it("rejects a signature made with the wrong secret", () => {
    expect(() => constructWebhookEvent(body, signed(body, "whsec_other"), SECRET)).toThrow(
      /mismatch/,
    );
  });

  it("rejects a tampered body (signature no longer matches)", () => {
    const header = signed(body);
    const tampered = body.replace("evt_1", "evt_hacked");
    expect(() => constructWebhookEvent(tampered, header, SECRET)).toThrow(/mismatch/);
  });
});

describe("Stripe HTTP client", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
    vi.stubEnv("STRIPE_PUBLISHABLE_KEY", "pk_test_123");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const okJson = (obj: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(obj) });

  it("getPublishableKey throws when unset", () => {
    vi.stubEnv("STRIPE_PUBLISHABLE_KEY", "");
    expect(() => getPublishableKey()).toThrow(/not configured/);
  });

  it("createPaymentIntent posts amount/currency/metadata + idempotency key and maps the result", async () => {
    fetchMock.mockResolvedValue(
      okJson({ id: "pi_1", client_secret: "pi_1_secret", status: "requires_payment_method" }),
    );
    const res = await createPaymentIntent({
      amountCents: 12345,
      currency: "EUR",
      orderId: "order_9",
      idempotencyKey: "idem-1",
    });
    expect(res).toEqual({
      id: "pi_1",
      clientSecret: "pi_1_secret",
      status: "requires_payment_method",
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.stripe.com/v1/payment_intents");
    expect(init.headers.Authorization).toBe("Bearer sk_test_123");
    expect(init.headers["Idempotency-Key"]).toBe("idem-1");
    const body = String(init.body);
    expect(body).toContain("amount=12345");
    expect(body).toContain("currency=eur"); // lower-cased
    expect(body).toContain("orderId");
  });

  it("throws Stripe's error message on a non-2xx response", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 402,
      json: () => Promise.resolve({ error: { message: "Your card was declined." } }),
    });
    await expect(
      createPaymentIntent({ amountCents: 100, currency: "eur", orderId: "o" }),
    ).rejects.toThrow("Your card was declined.");
  });

  it("🔴 createPaymentIntent sends setup_future_usage only when asked (#891)", async () => {
    // The customer's agreement to be charged off-session is recorded by Stripe
    // ON the authorisation, and the renewal claims its exemption under that
    // record. A payment created without it yields a token that is real, looks
    // right on the account screen and is refused on every renewal.
    fetchMock.mockResolvedValue(okJson({ id: "pi_x", client_secret: "s", status: "x" }));
    await createPaymentIntent({ amountCents: 100, currency: "eur", orderId: "o" });
    expect(String(fetchMock.mock.calls[0]![1].body)).not.toContain("setup_future_usage");

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(okJson({ id: "pi_y", client_secret: "s", status: "x" }));
    await createPaymentIntent({
      amountCents: 100,
      currency: "eur",
      orderId: "o",
      setupFutureUsage: "off_session",
    });
    expect(String(fetchMock.mock.calls[0]![1].body)).toContain("setup_future_usage=off_session");
  });

  it("🔴 retrievePaymentMethodFromIntent reports what the intent was opened with (#891)", async () => {
    // The guard that stops an unchargeable token being stored reads this, so a
    // client that dropped the field would make the guard permanently open —
    // `setupFutureUsage === null` would be true for every intent.
    fetchMock
      .mockResolvedValueOnce(
        okJson({
          id: "pi_1",
          payment_method: "pm_1",
          status: "succeeded",
          setup_future_usage: "off_session",
        }),
      )
      .mockResolvedValueOnce(okJson({ id: "pm_1", card: { brand: "visa", last4: "4242" } }));
    const reusable = await retrievePaymentMethodFromIntent("pi_1");
    expect(reusable).toMatchObject({
      id: "pm_1",
      brand: "visa",
      last4: "4242",
      setupFutureUsage: "off_session",
    });

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(okJson({ id: "pi_2", payment_method: "pm_2", status: "succeeded" }))
      .mockResolvedValueOnce(okJson({ id: "pm_2", card: { brand: "visa", last4: "1111" } }));
    const oneOff = await retrievePaymentMethodFromIntent("pi_2");
    expect(oneOff.setupFutureUsage, "an ordinary purchase must not look reusable").toBeNull();
  });

  it("🔴 createSetupIntent takes no money and asks for off-session use (#891)", async () => {
    // A SetupIntent rather than a nominal charge and refund: replacing a card
    // must not move money, and a charge-and-refund is a real fee and a line on
    // a statement somebody has to ring about.
    fetchMock.mockResolvedValue(okJson({ id: "seti_1", client_secret: "s", status: "x" }));
    await createSetupIntent({ metadata: { userId: "u_1" } });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.stripe.com/v1/setup_intents");
    const body = String(init.body);
    expect(body).toContain("usage=off_session");
    expect(body).toContain("userId");
    expect(body, "a setup must never carry an amount").not.toContain("amount=");
  });

  it("retrievePaymentIntent GETs by id", async () => {
    fetchMock.mockResolvedValue(okJson({ id: "pi_2", client_secret: "s", status: "succeeded" }));
    const res = await retrievePaymentIntent("pi_2");
    expect(res.status).toBe("succeeded");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.stripe.com/v1/payment_intents/pi_2");
    expect(init.method).toBe("GET");
  });

  it("refundPaymentIntent posts the intent id to /refunds", async () => {
    fetchMock.mockResolvedValue(okJson({ id: "re_1" }));
    await refundPaymentIntent("pi_3");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.stripe.com/v1/refunds");
    expect(String(init.body)).toContain("payment_intent=pi_3");
  });

  /**
   * M68 T68.1 (#677 AC2) — the refund's OWN id, from a recorded response.
   *
   * `STRIPE_REFUND_RESPONSE` is Stripe's documented `/v1/refunds` object with
   * its fields intact, not a two-key fixture shaped to whatever the code reads.
   * The difference matters here more than usual: `payment_intent` sits in the
   * same object and is the id we ALREADY had, so a fixture carrying only what
   * the implementation happens to want could not distinguish reading `id` from
   * reading `payment_intent` — and reading the wrong one would put a payment id
   * in a refund column, where it would look exactly like a reconciled row.
   */
  const STRIPE_REFUND_RESPONSE = {
    id: "re_3NkLxY2eZvKYlo2C0abcdefg",
    object: "refund",
    amount: 4000,
    balance_transaction: "txn_3NkLxY2eZvKYlo2C1hijklmn",
    charge: "ch_3NkLxY2eZvKYlo2C0opqrstu",
    created: 1_692_000_000,
    currency: "eur",
    payment_intent: "pi_3NkLxY2eZvKYlo2C0vwxyzab",
    reason: null,
    receipt_number: null,
    status: "succeeded",
  };

  it("refundPaymentIntent returns the REFUND's id, not the payment intent's", async () => {
    fetchMock.mockResolvedValue(okJson(STRIPE_REFUND_RESPONSE));

    const ref = await refundPaymentIntent("pi_3NkLxY2eZvKYlo2C0vwxyzab", 4000, "idem-refund");

    expect(ref).toBe("re_3NkLxY2eZvKYlo2C0abcdefg");
    // Named separately, because `toBe` above would also pass if the two ids
    // were equal — and the whole failure mode is returning the one we already
    // knew. A reconciliation joined on a payment intent matches nothing on a
    // statement that lists refunds.
    expect(ref).not.toBe(STRIPE_REFUND_RESPONSE.payment_intent);
  });

  it("refuses a refund response with no id rather than recording an empty reference", async () => {
    // Stripe always issues one, so this is a response we do not understand. An
    // empty string here would reach the ledger as `GATEWAY` with nothing after
    // it — a row that claims a reconciliation is possible when it is not.
    fetchMock.mockResolvedValue(okJson({ object: "refund", status: "succeeded" }));
    await expect(refundPaymentIntent("pi_4")).rejects.toThrow(/no id/);
  });

  it("throws when STRIPE_SECRET_KEY is unset", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    await expect(refundPaymentIntent("pi_x")).rejects.toThrow(/not configured/);
  });
});
