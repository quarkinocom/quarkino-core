import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { giveSystemRole } from "../../helpers/actors.js";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { seedShop, makeOfflineMethod } = await import("./_fixtures.js");

/**
 * The two public reads on the checkout surface, and the payment-link door
 * (M30 T30.20, #589).
 *
 * ## 🔴 Every pay-link refusal is the SAME refusal, on purpose
 *
 * A wrong token, an expired one, a revoked one and one whose amount has moved
 * are all indistinguishable. That is not laziness about error codes: 404 for
 * missing and 410 for expired, told apart, would let an enumerator learn which
 * orders exist and which links were once real. The token is 32 random bytes, so
 * guessing is infeasible; the identical refusal is what stops the endpoint
 * answering a question it was never asked.
 *
 * S3 asserts the bodies are **byte-identical**, not merely both 4xx. Asserting
 * two status codes would pass on an implementation that leaked the difference in
 * the message.
 *
 * ## Payment methods are filtered by currency, and only enabled ones appear
 *
 * A method whose provider is not registered, or which the shop has disabled, is
 * absent rather than listed-and-refused. The empty set is a real answer here —
 * a shop that has configured nothing yet must render a checkout that says so
 * rather than 500.
 */
describe("POST /checkout/pay-link — pay from a link an operator sent", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await seedShop();
  });

  const redeem = (token: unknown) =>
    app.inject({ method: "POST", url: "/checkout/pay-link", payload: { token } });

  it("🔴 S1 — an unknown token and a malformed one are the SAME refusal", async () => {
    const unknown = await redeem("a".repeat(64));
    const malformed = await redeem("short");

    // 🔴 Byte-identical. A difference between "no such link" and "not a link"
    // is a question an enumerator can ask repeatedly.
    expect([404, 409, 410]).toContain(unknown.statusCode);
    expect(malformed.statusCode).toBe(unknown.statusCode);
    expect(malformed.json()).toEqual(unknown.json());
  });

  it("S2 — a second, different input: a token of the right shape but never minted", async () => {
    const a = await redeem("b".repeat(64));
    const b = await redeem("c".repeat(64));
    expect(a.statusCode).toBe(b.statusCode);
    expect(a.json()).toEqual(b.json());
  });

  it("S3 — a missing token and a non-string token are 400 that names the field", async () => {
    expectValidationError(
      await app.inject({ method: "POST", url: "/checkout/pay-link", payload: {} }),
      "token",
    );
    expectValidationError(await redeem(12345), "token");
  });

  it("S4 — an undeclared property is refused", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/checkout/pay-link",
      payload: { token: "d".repeat(64), orderId: "someone-elses-order" },
    });
    // 🔴 `additionalProperties: false` matters here more than usual: a caller
    // who could name the order alongside the token could try to point a valid
    // link at a different order.
    expectValidationError(res);
  });

  it("S5 — the endpoint confers no session and sets no cookie", async () => {
    const res = await redeem("e".repeat(64));
    // Even on a refusal — but the rule is about the success path too: a payment
    // link is a bearer token for ONE order, never a way to become its owner.
    expect(res.cookies).toEqual([]);
  });

  it("S6 — it carries its own rate limit, tighter than the deployment ceiling", async () => {
    const res = await redeem("f".repeat(64));
    // 30 per 10 minutes, chosen against SHARED addresses: a household or an
    // office proxy is one address, and a tighter bound would lock out a second
    // customer of the same shop rather than an attacker. Asserted through the
    // header rather than by exhausting it — the limiter's state is not reset
    // between tests the way the database is.
    expect(res.headers["x-ratelimit-limit"]).toBe("30");
  });
});

describe("GET /checkout/payment-methods — what a customer may pay with", () => {
  let app: FastifyInstance;
  let adminCookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await seedShop();
    const admin = await prisma.user.create({ data: { email: "root@example.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const read = (query = "") =>
    app.inject({ method: "GET", url: `/checkout/payment-methods${query}` });
  const methods = (res: { json: () => unknown }) =>
    (res.json() as { methods: { key: string; isOffline: boolean }[] }).methods;

  it("S1 — a shop that has configured nothing answers with an empty list, not a 500", async () => {
    const res = await read();
    expect(res.statusCode).toBe(200);
    expect(methods(res)).toEqual([]);
  });

  it("S2 — a second, different input: a configured offline method is offered", async () => {
    await makeOfflineMethod(app, adminCookie, "bank");

    const res = await read("?currency=EUR");
    expect(res.statusCode).toBe(200);
    expect(methods(res).map((m) => m.key)).toContain("bank");
  });

  it("🔴 S3 — a method for another currency is absent, not listed and refused later", async () => {
    await makeOfflineMethod(app, adminCookie, "bank"); // currencyCodes: ["EUR"]

    // 🔴 A checkout that offered a method the order's currency cannot use would
    // fail at the last step, after the customer had chosen it.
    expect(methods(await read("?currency=USD")).map((m) => m.key)).not.toContain("bank");
    expect(methods(await read("?currency=EUR")).map((m) => m.key)).toContain("bank");
  });

  it("S4 — a disabled method disappears from the list", async () => {
    await makeOfflineMethod(app, adminCookie, "bank");
    // The column is `enabled`, not `isEnabled` — an updateMany naming the
    // wrong field matches nothing, changes nothing, and fails silently.
    const off = await prisma.paymentMethod.updateMany({
      where: { key: "bank" },
      data: { enabled: false },
    });
    expect(off.count, "the fixture disabled nothing").toBe(1);

    expect(methods(await read("?currency=EUR")).map((m) => m.key)).not.toContain("bank");
  });

  it("S5 — an undeclared query parameter is refused", async () => {
    expectValidationError(await read("?currency=EUR&includeDisabled=true"));
  });

  it("🔴 S6 — the list carries no provider credentials", async () => {
    await makeOfflineMethod(app, adminCookie, "bank");
    const res = await read("?currency=EUR");

    // Payment methods hold write-only provider credentials. A public read that
    // carried them would hand a shop's gateway keys to every visitor.
    for (const secret of [
      "secretKey",
      "apiKey",
      "credentials",
      "webhookSecret",
      "publishableKey",
    ]) {
      expect(res.body, `"${secret}" leaked into the public payment-method list`).not.toContain(
        secret,
      );
    }
  });
});

describe("GET /checkout/return/{providerKey} — the redirect gateway's landing", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await seedShop();
  });

  const ret = (providerKey: string, query = "") =>
    app.inject({ method: "GET", url: `/checkout/return/${providerKey}${query}` });

  it("🔴 S1 — an unknown provider is a 404 and settles nothing", async () => {
    const res = await ret("no-such-provider", "?Authority=A123&Status=OK");
    expectError(res, 404);
    // The query parameters are not trusted — an unknown or forged authority is
    // indistinguishable from a cancelled payment, and neither settles anything.
    expect(await prisma.paymentTransaction.count({ where: { status: "CONFIRMED" } })).toBe(0);
  });

  it("S2 — a second, different input: a different unknown provider answers the same", async () => {
    const a = await ret("provider-one");
    const b = await ret("provider-two");
    expect(a.statusCode).toBe(b.statusCode);
    expect(a.json()).toEqual(b.json());
  });

  it("🔴 S3 — the endpoint takes no credentials and mints no session", async () => {
    const res = await ret("no-such-provider", "?Authority=A1&Status=OK");
    // A customer's browser lands here after a redirect. It must not become an
    // authenticated session on the strength of a query string.
    expect(res.cookies).toEqual([]);
  });

  it("S4 — an undeclared query parameter does not crash the landing", async () => {
    const res = await ret("no-such-provider", "?Authority=A1&Status=OK&extra=1");
    // Whatever the answer, it is not a 500: a gateway appends its own
    // parameters, and refusing to record a payment the customer already made is
    // the failure mode this endpoint exists to avoid.
    expect(res.statusCode).toBeLessThan(500);
  });
});
