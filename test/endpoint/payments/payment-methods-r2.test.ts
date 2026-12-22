import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

/** Round 2 of the payment-method admin (F-528, F-529, F-530). */
let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  cookie = (await asAdmin(app)).cookie;
  await prisma.currency.create({
    data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
  });
});

const call = (method: string, url: string, payload?: unknown) =>
  app.inject({
    method: method as "GET",
    url: `/admin/payments${url}`,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload }),
  } as never);

describe("POST /admin/payments/methods — F-528: the provider and isOffline agree", () => {
  it("🔴 422s for provider offline with isOffline false, naming the field", async () => {
    const res = await call("POST", "/methods", {
      key: "bank",
      title: "Bank",
      providerKey: "offline",
      isOffline: false,
    });
    expect(res.statusCode).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["isOffline"]);
  });

  it("🔴 422s for an online provider with isOffline true", async () => {
    const res = await call("POST", "/methods", {
      key: "card",
      title: "Card",
      providerKey: "stripe",
      isOffline: true,
    });
    expect(res.statusCode).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["isOffline"]);
  });

  it("🔴 leaves isOffline unset to follow the provider", async () => {
    const res = await call("POST", "/methods", {
      key: "bank",
      title: "Bank",
      providerKey: "offline",
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().method.isOffline).toBe(true);
    expect(
      (await prisma.paymentMethod.findFirstOrThrow({ where: { key: "bank" } })).isOffline,
    ).toBe(true);
  });

  it("🔴 PATCH 422s when the new provider disagrees with the stored flag", async () => {
    const made = await call("POST", "/methods", {
      key: "bank",
      title: "Bank",
      providerKey: "offline",
    });
    const id = made.json().method.id as string;
    const res = await call("PATCH", `/methods/${id}`, { providerKey: "stripe" });
    expect(res.statusCode).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["isOffline"]);
    const ok = await call("PATCH", `/methods/${id}`, { providerKey: "stripe", isOffline: false });
    expect(ok.statusCode).toBe(200);
  });
});

describe("POST /admin/payments/methods — F-529: currency codes", () => {
  it("🔴 upper-cases a small-letter code on write", async () => {
    const res = await call("POST", "/methods", {
      key: "card",
      title: "Card",
      providerKey: "stripe",
      currencyCodes: ["eur"],
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().method.currencyCodes).toEqual(["EUR"]);
    expect(
      (await prisma.paymentMethod.findFirstOrThrow({ where: { key: "card" } })).currencyCodes,
    ).toEqual(["EUR"]);
  });

  it("🔴 422s for a code that is not one of the instance's currencies", async () => {
    const res = await call("POST", "/methods", {
      key: "card",
      title: "Card",
      providerKey: "stripe",
      currencyCodes: ["EUR", "XYZ"],
    });
    expect(res.statusCode).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["currencyCodes"]);
  });

  it("🔴 PATCH normalises and checks the codes too", async () => {
    const made = await call("POST", "/methods", {
      key: "card",
      title: "Card",
      providerKey: "stripe",
    });
    const id = made.json().method.id as string;
    expect((await call("PATCH", `/methods/${id}`, { currencyCodes: ["ZZZ"] })).statusCode).toBe(
      422,
    );
    const ok = await call("PATCH", `/methods/${id}`, { currencyCodes: ["eur", "EUR"] });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().method.currencyCodes).toEqual(["EUR"]);
  });
});

describe("GET /admin/payments/methods — F-530: the count is per method", () => {
  it("🔴 two methods of one provider show their own counts", async () => {
    const a = (
      await call("POST", "/methods", { key: "card-a", title: "A", providerKey: "stripe" })
    ).json().method.id as string;
    const b = (
      await call("POST", "/methods", { key: "card-b", title: "B", providerKey: "stripe" })
    ).json().method.id as string;
    const user = await prisma.user.create({ data: { email: "p@x.com", role: "CUSTOMER" } });
    for (const [i, methodKey] of ["card-a", "card-a", "card-a", "card-b"].entries()) {
      await prisma.paymentTransaction.create({
        data: {
          providerKey: "stripe",
          methodKey,
          providerRef: `ref-${i}`,
          amountMinor: 100,
          currencyCode: "EUR",
          status: "PENDING",
          userId: user.id,
        } as never,
      });
    }
    const countOf = async (id: string) =>
      (await call("GET", `/methods/${id}`)).json().method.transactionCount as number;
    expect(await countOf(a)).toBe(3);
    expect(await countOf(b)).toBe(1);
  });
});
