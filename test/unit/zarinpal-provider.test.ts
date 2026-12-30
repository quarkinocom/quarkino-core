import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ZarinPal's code table, against recorded responses (M62b T62.4, #2).
 *
 * ## Why a unit test carries this and not the integration one
 *
 * The gateway's protocol is a table of numbers with two traps in it, and both
 * are cheap to get wrong and expensive to discover: `101` means SUCCESS, and
 * the two calls disagree about the unit unless somebody pins it. Neither is a
 * question about our database, so neither should need one — an assertion that
 * has to stand up a Postgres row to prove that `101` is not an error is an
 * assertion nobody will re-run while editing the mapping.
 *
 * Every response below is the shape the vendor's document specifies
 * (`docs/payments-zarinpal.md`), including the detail that `errors` comes back
 * as an EMPTY ARRAY on success — which is the one that makes a naive
 * `if (body.errors)` classify every successful call as a failure.
 */

const repo = vi.hoisted(() => ({
  listActivePaymentMethods: vi.fn(),
  findPaymentMethodsByKeys: vi.fn(),
  findPaymentTransactionByProviderRef: vi.fn(),
  findPaymentTransactionById: vi.fn(),
}));
vi.mock("../../src/repositories/payments/payment-method.repository.js", () => ({
  listActivePaymentMethods: repo.listActivePaymentMethods,
  findPaymentMethodsByKeys: repo.findPaymentMethodsByKeys,
}));
vi.mock("../../src/repositories/payments/payment-transaction.repository.js", () => ({
  findPaymentTransactionByProviderRef: repo.findPaymentTransactionByProviderRef,
  findPaymentTransactionById: repo.findPaymentTransactionById,
}));
const methodService = vi.hoisted(() => ({ decryptMethodCredentials: vi.fn() }));
vi.mock("../../src/services/payments/method-credentials.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/payments/method-credentials.js")>()),
  ...methodService,
}));

const { zarinpalPaymentProvider, toRials, MAX_AMOUNT_RIALS } =
  await import("../../src/services/payments/providers/zarinpal.provider.js");
const { AppError } = await import("../../src/utils/app-error.js");

const method = (key: string) => ({
  key,
  providerKey: "zarinpal",
  credentials: { merchant_id: "sealed" },
  settings: { callback_url: "https://shop.example/checkout/return/zarinpal", sandbox: true },
});

/** Every call the provider made, so the URL and the body are both assertable. */
let calls: { url: string; body: Record<string, unknown> }[] = [];

/** Queue one response per call, in order. */
function respond(...bodies: unknown[]): void {
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: { body: string }) => {
      calls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      const body = bodies[Math.min(i++, bodies.length - 1)];
      return Promise.resolve({ json: () => Promise.resolve(body) } as Response);
    }),
  );
}

const ok = (data: Record<string, unknown>) => ({ data, errors: [] });
const refused = (code: number) => ({ data: [], errors: { code, message: "…" } });

beforeEach(() => {
  calls = [];
  repo.listActivePaymentMethods.mockResolvedValue([method("zarinpal")]);
  repo.findPaymentTransactionById.mockResolvedValue(null);
  methodService.decryptMethodCredentials.mockReturnValue({
    merchant_id: "00000000-0000-0000-0000-000000000000",
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("the currency trap is pinned in one place (hazard 2)", () => {
  it("converts tomans to rials, on a number that is not round", () => {
    // A round number would pass whether the factor were 10 or 1 in some
    // arithmetic slip; 123,457 would not.
    expect(toRials(123_457, "IRT")).toBe(1_234_570);
    expect(toRials(123_457, "irt")).toBe(1_234_570);
  });

  it("leaves rials alone", () => {
    expect(toRials(123_457, "IRR")).toBe(123_457);
  });

  it("sends RIALS to request, whatever the order's currency is", async () => {
    respond(ok({ code: 100, authority: "S00000000000000000000000000000000001" }));
    await zarinpalPaymentProvider.startPayment({
      amountMinor: 5_000,
      currencyCode: "IRT",
      reference: "txn_1",
    });
    // Both halves matter: the amount converted, and `currency` pinned to IRR so
    // the verify call — which is specified in rials — cannot disagree with it.
    expect(calls[0]!.body["amount"]).toBe(50_000);
    expect(calls[0]!.body["currency"]).toBe("IRR");
  });

  it("🔴 #349: with no return address of its own, sends this instance's, and does not ask for one", async () => {
    expect(
      zarinpalPaymentProvider.settingFields?.find((field) => field.key === "callback_url"),
    ).toMatchObject({ required: false });
    const plain = method("zarinpal");
    repo.listActivePaymentMethods.mockResolvedValue([{ ...plain, settings: { sandbox: true } }]);
    respond(ok({ code: 100, authority: "S00000000000000000000000000000000001" }));
    await zarinpalPaymentProvider.startPayment({
      amountMinor: 5_000,
      currencyCode: "IRT",
      reference: "txn_1",
    });
    expect(calls[0]!.body["callback_url"]).toMatch(/\/payments\/return\/zarinpal$/);
  });

  it("declares the two currencies it can settle, and no others", () => {
    expect(zarinpalPaymentProvider.supportsCurrency?.("IRR")).toBe(true);
    expect(zarinpalPaymentProvider.supportsCurrency?.("irt")).toBe(true);
    expect(zarinpalPaymentProvider.supportsCurrency?.("EUR")).toBe(false);
    expect(zarinpalPaymentProvider.supportsCurrency?.("USD")).toBe(false);
  });

  it("refuses an unsupported currency without calling the gateway (AC 8)", async () => {
    respond(ok({ code: 100, authority: "S1" }));
    await expect(
      zarinpalPaymentProvider.startPayment({
        amountMinor: 1_000,
        currencyCode: "EUR",
        reference: "txn_eur",
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(calls, "nothing may reach the gateway in a currency it cannot settle").toEqual([]);
  });

  it.each([
    ["-9 naming the amount", -9, [{ amount: "…" }], 400, "payment_gateway.gateway_refused"],
    ["-9 naming nothing", -9, undefined, 400, "payment_gateway.gateway_refused"],
    [
      "-9 naming the merchant",
      -9,
      [{ merchant_id: "…" }],
      400,
      "payment_gateway.gateway_unavailable",
    ],
    ["-9 as an object", -9, { callback_url: "…" }, 400, "payment_gateway.gateway_unavailable"],
    ["-12, asked too often", -12, undefined, 502, "payment_gateway.gateway_unavailable"],
    ["-10, the setup's", -10, undefined, 400, "payment_gateway.gateway_unavailable"],
  ])(
    "🔴 a start refused says whose it is to fix: %s",
    async (_, code, validations, status, key) => {
      respond({ data: [], errors: { code, message: "…", validations } });
      await expect(
        zarinpalPaymentProvider.startPayment({
          amountMinor: 5_000,
          currencyCode: "IRR",
          reference: "txn_4",
        }),
      ).rejects.toMatchObject({ statusCode: status, messageKey: key });
    },
  );

  it("refuses an amount over the gateway's ceiling before calling it (-41)", async () => {
    respond(ok({ code: 100, authority: "S1" }));
    await expect(
      zarinpalPaymentProvider.startPayment({
        amountMinor: MAX_AMOUNT_RIALS + 1,
        currencyCode: "IRR",
        reference: "txn_big",
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(calls).toEqual([]);
  });
});

describe("starting a payment (AC 1)", () => {
  it("returns a redirect to StartPay with the authority as the provider ref", async () => {
    respond(ok({ code: 100, authority: "S00000000000000000000000000000000001", fee: 0 }));
    const started = await zarinpalPaymentProvider.startPayment({
      amountMinor: 250_000,
      currencyCode: "IRR",
      reference: "txn_2",
      description: "Order 42",
    });
    expect(started.kind).toBe("redirect");
    expect(started.providerRef).toBe("S00000000000000000000000000000000001");
    expect(started.redirectUrl).toBe(
      "https://sandbox.zarinpal.com/pg/StartPay/S00000000000000000000000000000000001",
    );
    // The sandbox is opt-in through the method's settings, so the host is the
    // sandbox one here and would be the live one for an instance that had not
    // said otherwise.
    expect(calls[0]!.url).toBe("https://sandbox.zarinpal.com/pg/v4/payment/request.json");
  });

  it("truncates the description to the 500 characters the gateway accepts (-9)", async () => {
    respond(ok({ code: 100, authority: "S1" }));
    await zarinpalPaymentProvider.startPayment({
      amountMinor: 1_000,
      currencyCode: "IRR",
      reference: "txn_3",
      description: "x".repeat(900),
    });
    expect(String(calls[0]!.body["description"]).length).toBe(500);
  });

  it("refuses when the gateway does not answer 100", async () => {
    respond(refused(-10));
    await expect(
      zarinpalPaymentProvider.startPayment({
        amountMinor: 1_000,
        currencyCode: "IRR",
        reference: "txn_4",
      }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("refuses when the method is not configured — no merchant id, no call", async () => {
    repo.listActivePaymentMethods.mockResolvedValue([]);
    respond(ok({ code: 100, authority: "S1" }));
    await expect(
      zarinpalPaymentProvider.startPayment({
        amountMinor: 1_000,
        currencyCode: "IRR",
        reference: "txn_5",
      }),
    ).rejects.toBeInstanceOf(AppError);
    expect(calls).toEqual([]);
  });
});

describe("the return, verified server-to-server (AC 2, AC 3)", () => {
  const attempt = {
    id: "txn",
    providerKey: "zarinpal",
    providerRef: "S1",
    status: "PENDING",
    methodKey: null as string | null,
    amountMinor: 30_000,
    currencyCode: "IRR",
  };
  type Attempt = Parameters<NonNullable<typeof zarinpalPaymentProvider.recheck>>[0];

  it("#338: an answer that never came is `pending`, not an error and not a refusal", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("timed out")));
    expect(await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } })).toEqual({
      kind: "pending",
      providerRef: "S1",
    });
  });

  it("🔴 #338: verifies with the method the attempt was started on, switched off or not, and no other", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue({ ...attempt, methodKey: "old" });
    // Not among the active ones any more.
    repo.findPaymentMethodsByKeys.mockResolvedValue([method("old")]);
    methodService.decryptMethodCredentials.mockImplementation((m: { key: string }) => ({
      merchant_id: `merchant-of-${m.key}`,
    }));
    respond(ok({ code: 100, ref_id: 1 }));
    await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } });
    expect(calls[0]!.body["merchant_id"]).toBe("merchant-of-old");

    repo.findPaymentMethodsByKeys.mockResolvedValue([]);
    calls = [];
    expect(
      await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } }),
    ).toMatchObject({ kind: "pending" });
    expect(calls).toEqual([]);
  });

  describe("the scheduled re-check (#338)", () => {
    const recheck = () => zarinpalPaymentProvider.recheck!(attempt as unknown as Attempt);
    const paths = () => calls.map((call) => call.url.split("/").pop());

    it.each(["PAID", "VERIFIED"])("%s: the payment is verified, and only then", async (status) => {
      respond(ok({ status, code: 100 }), ok({ code: 100, ref_id: 42 }));
      expect(await recheck()).toMatchObject({ kind: "confirmed", bankRef: "42" });
      expect(paths()).toEqual(["inquiry.json", "verify.json"]);
      expect(calls[1]!.body["amount"]).toBe(30_000);
    });

    it.each([
      ["IN_BANK", "pending"],
      ["FAILED", "failed"],
      ["REVERSED", "failed"],
    ])("%s is %s, and nothing is verified", async (status, kind) => {
      respond(ok({ status, code: 100 }));
      expect(await recheck()).toMatchObject({ kind });
      expect(paths()).toEqual(["inquiry.json"]);
    });

    it("an authority it does not know settles nothing; no state at all is no answer", async () => {
      respond(refused(-54));
      expect(await recheck()).toMatchObject({ kind: "unattributable" });
      respond(ok({ code: 100 }));
      await expect(recheck()).rejects.toMatchObject({ statusCode: 502 });
    });
  });

  it("🔴 treats 101 exactly as it treats 100 — the double-click case", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    respond(ok({ code: 100, ref_id: 987654 }), ok({ code: 101, ref_id: 987654 }));

    const first = await zarinpalPaymentProvider.completeReturn!({
      query: { Authority: "S1", Status: "OK" },
    });
    const second = await zarinpalPaymentProvider.completeReturn!({
      query: { Authority: "S1", Status: "OK" },
    });

    expect(first).toEqual({
      kind: "confirmed",
      providerRef: "S1",
      status: "verified",
      bankRef: "987654",
      // What the gateway was asked to verify, and so what it confirmed: the
      // settlement compares it with the attempt's (M81 T81.8, D81.6).
      amountMinor: 30000,
      currencyCode: "IRR",
    });
    // 101 is SUCCESS. Reading it as an error is the classic integration bug and
    // it turns a double-click into a customer who paid and has no order.
    expect(second).toEqual({
      kind: "confirmed",
      providerRef: "S1",
      status: "already_verified",
      bankRef: "987654",
      // What the gateway was asked to verify, and so what it confirmed: the
      // settlement compares it with the attempt's (M81 T81.8, D81.6).
      amountMinor: 30000,
      currencyCode: "IRR",
    });
  });

  it("🔒 never reads a status out of the query — a forged 'OK' still verifies", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    respond(refused(-51));
    const outcome = await zarinpalPaymentProvider.completeReturn!({
      query: { Authority: "S9", Status: "OK" },
    });
    // The browser said OK. The gateway said "not paid". The gateway wins, and
    // the call was actually made rather than short-circuited on the parameter.
    expect(outcome).toEqual({ kind: "cancelled", providerRef: "S9", status: "not_paid" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://sandbox.zarinpal.com/pg/v4/payment/verify.json");
  });

  it("🔒 verifies against OUR amount, never one the caller could name", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue({
      ...attempt,
      amountMinor: 10_000_000,
    });
    respond(ok({ code: 100, ref_id: 1 }));
    await zarinpalPaymentProvider.completeReturn!({
      query: { Authority: "S1", Status: "OK", amount: "1" },
    });
    // `amount=1` on the URL is ignored; the attempt's own figure is sent.
    expect(calls[0]!.body["amount"]).toBe(10_000_000);
  });

  it("is unattributable — never 'failed' — when nothing matches the authority", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(null);
    respond(ok({ code: 100 }));
    const outcome = await zarinpalPaymentProvider.completeReturn!({
      query: { Authority: "S-forged", Status: "OK" },
    });
    expect(outcome.kind).toBe("unattributable");
    // And no verify call was made at all: an unknown authority must not become
    // a request we send on an attacker's behalf.
    expect(calls).toEqual([]);
  });

  it("is unattributable when the return carries no authority", async () => {
    const outcome = await zarinpalPaymentProvider.completeReturn!({ query: { Status: "OK" } });
    expect(outcome.kind).toBe("unattributable");
  });

  it("🔒 never settles on an amount mismatch (-50)", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    respond(refused(-50));
    const outcome = await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } });
    // Either the unit is wrong or somebody moved the amount. Both are things an
    // operator must see; neither is a payment.
    expect(outcome).toEqual({
      kind: "failed",
      providerRef: "S1",
      reason: "amount_mismatch",
      status: "-50",
    });
  });

  it("classifies the configuration codes as configuration, not as a decline", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    for (const code of [-9, -10, -11, -12, -14, -53]) {
      respond(refused(code));
      const outcome = await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } });
      expect(outcome, `code ${code}`).toEqual({
        kind: "failed",
        providerRef: "S1",
        reason: "configuration",
        status: String(code),
      });
    }
  });

  it("treats an authority the gateway does not know as unattributable (-54)", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    respond(refused(-54));
    const outcome = await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } });
    expect(outcome.kind).toBe("unattributable");
  });

  it("falls through to a plain decline for anything unnamed", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    respond(refused(-33));
    const outcome = await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } });
    expect(outcome).toEqual({
      kind: "failed",
      providerRef: "S1",
      reason: "declined",
      status: "-33",
    });
  });

  it("🔒 quotes none of the gateway's own words back (M45)", async () => {
    repo.findPaymentTransactionByProviderRef.mockResolvedValue(attempt);
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          json: () =>
            Promise.resolve({
              data: [],
              errors: { code: -33, message: "merchant 00000000 secret leaked here" },
            }),
        } as Response),
      ),
    );
    const outcome = await zarinpalPaymentProvider.completeReturn!({ query: { Authority: "S1" } });
    expect(JSON.stringify(outcome)).not.toContain("secret leaked here");
  });
});

describe("🔴 the capability the gateway does not have (AC 7)", () => {
  it("refuses a refund with a typed error rather than reporting one that never happened", async () => {
    // NOT `{ kind: "none" }`. That branch is a SUCCESS — it means the money
    // went back and the gateway names no reference — and `refund-claim.ts`
    // records it as SUCCEEDED. Returning it here would write a row saying a
    // customer had been paid back when nothing was sent.
    await expect(
      zarinpalPaymentProvider.refund({ providerRef: "S1", currencyCode: "IRR" }),
    ).rejects.toBeInstanceOf(AppError);
  });

  it("declares no mandates (AC 6) and implements neither mandate method", () => {
    expect(zarinpalPaymentProvider.supportsMandates).toBe(false);
    expect(zarinpalPaymentProvider.authoriseMandate).toBeUndefined();
    expect(zarinpalPaymentProvider.chargeMandate).toBeUndefined();
  });

  it("declares the return capability rather than leaving it to be inferred", () => {
    expect(zarinpalPaymentProvider.supportsReturn).toBe(true);
    expect(typeof zarinpalPaymentProvider.completeReturn).toBe("function");
  });

  it("has no `resume`, deliberately", () => {
    // ZarinPal has no read-only status call: its only query is `verify`, which
    // is the settling act itself. A `resume` implemented as verify would make a
    // status read move money's state, so the optional member is left unset and
    // `completeReturn` carries the flow.
    expect(zarinpalPaymentProvider.resume).toBeUndefined();
  });
});
