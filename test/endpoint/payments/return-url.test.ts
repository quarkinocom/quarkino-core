import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { expectError } from "../../helpers/contract.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const gw = await import("../../helpers/iran-gateways.js");
const { STOREFRONT_URL_KEY, STOREFRONT_RETURN_ORIGINS_KEY } =
  await import("../../../src/services/settings/storefront-url.js");

/**
 * A client-named return page (P0-5): `returnUrl` on the start of a payment,
 * here a wallet top-up through Zibal (a redirect gateway), the payer back by
 * GET. Accepted only on an origin the organisation allows: its storefront's,
 * or one listed in `storefront_return_origins`. Never an open redirect.
 */
const TRACK = 3714561234;

describe("POST /me/wallets/{id}/deposits — returnUrl, where a payer returns after a gateway (P0-5)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp({ modules: ["wallet", "payments"] });
    await app.ready();
  }, 60_000);
  afterAll(async () => app.close());
  afterEach(() => vi.unstubAllGlobals());

  const setting = (key: string, type: string, value: string) =>
    prisma.setting.upsert({
      where: { key },
      update: { value: value as never },
      create: { key, group: "seo", label: key, type: type as never, value: value as never },
    });

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    await gw.iranianInstance("IRR");
    await gw.configureGateway("zibal", { merchant: "merchant-code" });
    await setting(STOREFRONT_URL_KEY, "URL", "https://shop.example");
    await setting(
      STOREFRONT_RETURN_ORIGINS_KEY,
      "TEXTAREA",
      "https://app.shop.example\n\nnot a url",
    );
  });

  async function deposit(returnUrl?: string) {
    const { provisionAccount } = await import("../../../src/services/auth/account-points.js");
    const user = await asUser(app);
    await provisionAccount({ userId: user.id });
    const wallet = await prisma.wallet.findFirstOrThrow({ where: { ownerUserId: user.id } });
    gw.gatewaySays({ body: { result: 100, trackId: TRACK, message: "success" } });
    return app.inject({
      method: "POST",
      url: `/me/wallets/${wallet.id}/deposits`,
      headers: { cookie: user.cookie },
      payload: { amountMinor: 250_000, methodKey: "zibal", ...(returnUrl ? { returnUrl } : {}) },
    });
  }

  const back = () => {
    gw.gatewaySays({
      body: { result: 100, amount: 250_000, status: 1, refNumber: 99887766, message: "success" },
    });
    return gw.returnByGet(app, "zibal", { trackId: String(TRACK), success: "1", status: "2" });
  };

  it("R1 a page on a listed origin is where the payer lands, with payment and status set over its own", async () => {
    const started = await deposit(
      "https://app.shop.example/wallet/done?from=topup&status=forged#top",
    );
    expect(started.statusCode, started.body.slice(0, 300)).toBe(201);
    const attempt = await prisma.paymentTransaction.findFirstOrThrow({});
    expect(attempt.returnUrl).toBe("https://app.shop.example/wallet/done?from=topup&status=forged");

    const res = await back();
    expect(res.statusCode).toBe(303);
    const landed = new URL(String(res.headers.location));
    expect(landed.origin + landed.pathname).toBe("https://app.shop.example/wallet/done");
    expect(landed.searchParams.get("from")).toBe("topup");
    expect(landed.searchParams.get("status")).toBe("paid");
    expect(landed.searchParams.get("payment")).toBe(attempt.id);
  });

  it("R2 a page on the storefront's own origin is accepted without being listed", async () => {
    expect((await deposit("https://shop.example/account/wallet")).statusCode).toBe(201);
    const landed = new URL(String((await back()).headers.location));
    expect(landed.origin + landed.pathname).toBe("https://shop.example/account/wallet");
  });

  it("R3 without one, the storefront's result page, as before", async () => {
    expect((await deposit()).statusCode).toBe(201);
    const landed = new URL(String((await back()).headers.location));
    expect(landed.origin + landed.pathname).toBe("https://shop.example/payments/result");
  });

  it.each([
    ["another origin", "https://elsewhere.test/done"],
    ["a look-alike host", "https://shop.example.evil.test/done"],
    ["the right host on another scheme", "http://shop.example/done"],
    ["the right host on another port", "https://shop.example:8443/done"],
    ["credentials in the address", "https://user:pw@shop.example/done"],
    ["a scheme-relative address", "//shop.example/done"],
    ["a relative path", "/account/wallet"],
    ["a script", "javascript:alert(1)"],
  ])("R4 %s is refused, 422, and no attempt is started", async (_what, returnUrl) => {
    const res = await deposit(returnUrl);
    const envelope = expectError(res, 422);
    expect(envelope.key).toBe("payments.return_url_not_allowed");
    expect(envelope.details?.fieldKeys).toMatchObject({
      returnUrl: "payments.return_url_not_allowed",
    });
    expect(await prisma.paymentTransaction.count()).toBe(0);
    // The deposit was opened for this payment alone; it is closed, not left pending.
    expect((await prisma.walletDeposit.findFirstOrThrow({})).status).toBe("CANCELLED");
  });

  it("R5 an origin taken off the list between the start and the return is not gone to", async () => {
    expect((await deposit("https://app.shop.example/wallet/done")).statusCode).toBe(201);
    await setting(STOREFRONT_RETURN_ORIGINS_KEY, "TEXTAREA", "");
    const landed = new URL(String((await back()).headers.location));
    expect(landed.origin + landed.pathname).toBe("https://shop.example/payments/result");
  });
});
