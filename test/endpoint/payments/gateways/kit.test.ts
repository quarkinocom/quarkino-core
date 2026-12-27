import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../../src/app.js");
const { resetDatabase } = await import("../../../helpers/db.js");
const gw = await import("../../../helpers/iran-gateways.js");
const { prisma } = await import("../../../helpers/db.js");
const { asAdmin } = await import("../../../helpers/actors.js");
const money = await import("../../../../src/services/payments/providers/iran/money.js");
const { mintOrderId } = await import("../../../../src/services/payments/providers/iran/attempt.js");
const { queryValue } = await import("../../../../src/services/payments/providers/iran/gateway.js");
const { listCheckoutPaymentMethods } =
  await import("../../../../src/services/payments/payment-method.service.js");
const { addTestPaymentProvider, removeTestPaymentProvider, definePaymentProvider } =
  await import("../../../../src/services/payments/providers/index.js");

/**
 * What the Iranian gateways share (#157): the unit conversion, the "only when
 * configured" rule, the descriptor the panel builds a form from, the POST
 * return and the page that posts a payer to a bank.
 */

describe("a field the bank sent back", () => {
  it("is read under any casing of its name, an exact spelling first", () => {
    expect(queryValue({ RESCODE: "0" }, "ResCode", "resCode")).toBe("0");
    expect(queryValue({ token: " t1 " }, "Token")).toBe("t1");
    expect(queryValue({ Token: "exact", token: "other" }, "Token")).toBe("exact");
    expect(queryValue({ Token: "", TOKEN: "later" }, "Token")).toBe("later");
    expect(queryValue({ other: "x" }, "Token")).toBe("");
  });
});

describe("rials and tomans", () => {
  it("converts both ways on numbers that are not round", () => {
    expect(money.toGatewayUnit(1_234, "IRT", "IRR")).toBe(12_340);
    expect(money.toGatewayUnit(12_340, "IRR", "IRT")).toBe(1_234);
    expect(money.toGatewayUnit(1_234, "IRT", "IRT")).toBe(1_234);
    expect(money.fromGatewayUnit(1_234, "IRT", "IRR")).toBe(12_340);
    expect(money.fromGatewayUnit(12_340, "IRR", "IRT")).toBe(1_234);
  });

  it("🔴 refuses what does not convert exactly, rather than rounding the payer's money", () => {
    expect(money.toGatewayUnit(12_345, "IRR", "IRT")).toBeNull();
    expect(money.fromGatewayUnit(12_345, "IRR", "IRT")).toBeNull();
    expect(money.fromGatewayUnit(1.5, "IRR", "IRR")).toBeNull();
  });

  it("mints numeric order ids a bank can take, as safe integers", () => {
    const id = mintOrderId(Date.parse("2026-12-22T00:00:00Z"));
    expect(Number.isSafeInteger(id)).toBe(true);
    expect(Number.isSafeInteger(mintOrderId(Date.parse("2250-01-01T00:00:00Z")))).toBe(true);
  });
});

describe("the gateways' shared surface", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await gw.iranianInstance("IRR");
  });

  it("🔴 offers a method only once its required credentials are held", async () => {
    await prisma.paymentMethod.create({
      data: { key: "zibal", title: "Zibal", providerKey: "zibal", credentials: {} },
    });
    await gw.configureGateway("saman", { terminal_id: "1" });

    const listed = await app.inject({ method: "GET", url: "/payments/methods?currency=IRR" });
    expect(listed.json().methods.map((m: { key: string }) => m.key)).toEqual(["saman"]);
    expect((await listCheckoutPaymentMethods("IRR")).map((m) => m.key)).toEqual(["saman"]);
  });

  it("describes every gateway's fields for the panel, labelled", async () => {
    const { cookie } = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/payments/methods",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(200);
    const saman = res.json().providers.find((p: { key: string }) => p.key === "saman") as Record<
      string,
      unknown
    >;
    expect(saman).toMatchObject({
      label: "Saman Electronic Payment (SEP)",
      labelKey: "payment.provider.saman",
      localizedLabel: "Saman Electronic Payment (SEP)",
      credentialFields: [
        {
          key: "terminal_id",
          labelKey: "payment.credential.terminal_id",
          required: true,
          type: "text",
        },
      ],
      settingFields: [{ key: "callback_url", required: false, type: "url" }],
    });
    // #212: `label` is the reader's too, and not the code's English.
    const inPersian = await app.inject({
      method: "GET",
      url: "/admin/payments/methods",
      headers: { cookie, "accept-language": "fa" },
    });
    expect(
      inPersian.json().providers.find((p: { key: string }) => p.key === "zarinpal").label,
    ).toBe("زرین‌پال");
    const zarinpal = res.json().providers.find((p: { key: string }) => p.key === "zarinpal");
    expect(zarinpal.credentialFields.map((f: { key: string }) => f.key)).toEqual(["merchant_id"]);
  });

  it("🔒 a return to one gateway never settles an attempt another gateway started", async () => {
    await gw.configureGateway("saman", { terminal_id: "1" });
    await gw.configureGateway("zibal", { merchant: "m" });
    gw.gatewaySays({ body: { status: 1, token: "4242" } });
    const deposit = await gw.startDeposit(app, "saman", 10_000);

    const calls = gw.gatewaySays({ body: { result: 100, amount: 10_000 } });
    const res = await gw.returnByGet(app, "zibal", { trackId: "4242", success: "1" });

    expect(gw.resultOf(res)).toBe("cancelled");
    expect(calls).toEqual([]);
    expect(await gw.attemptStatus(deposit.transactionId)).toBe("PENDING");
  });

  it("the POST return reads a gateway's form from another origin, cookie or not", async () => {
    const res = await gw.returnByPost(app, "saman", { Token: "nobody" });
    expect(gw.resultOf(res)).toBe("cancelled");
  });

  describe("the page that posts a payer to a bank", () => {
    const provider = definePaymentProvider({
      key: "test_form_bank",
      label: "Form bank",
      startPayment: () => Promise.reject(new Error("unused")),
      refund: () => Promise.reject(new Error("unused")),
      redirectForm: (ref: string) =>
        Promise.resolve(
          ref === "R-1"
            ? { action: "https://bank.example/pay", fields: { RefId: 'R-1"><script>' } }
            : null,
        ),
    });
    beforeAll(() => addTestPaymentProvider(provider));
    afterAll(() => removeTestPaymentProvider("test_form_bank"));

    it("answers one form, escaped, whose policy lets it go only to the bank", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/payments/redirect/test_form_bank?ref=R-1",
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/html");
      expect(res.body).toContain('action="https://bank.example/pay"');
      expect(res.body).toContain('name="RefId" value="R-1&quot;&gt;&lt;script&gt;"');
      expect(String(res.headers["content-security-policy"])).toContain(
        "form-action https://bank.example",
      );
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("is a 404 for a reference the gateway does not hold, and for a gateway with no form", async () => {
      expect(
        (await app.inject({ method: "GET", url: "/payments/redirect/test_form_bank?ref=R-2" }))
          .statusCode,
      ).toBe(404);
      expect(
        (await app.inject({ method: "GET", url: "/payments/redirect/saman?ref=R-1" })).statusCode,
      ).toBe(404);
    });
  });
});
