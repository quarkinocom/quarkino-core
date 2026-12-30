import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import {
  expectError,
  expectFieldValidationError,
  expectValidationError,
} from "../../helpers/contract.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithout } = await import("../../helpers/actors.js");

/**
 * The shop's gift packaging options (`/admin/gift-packaging`). An option is
 * priced per currency, exactly; the list says, for each, the active currencies
 * it has no price in, because a basket in one of them is not offered it.
 */
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  await prisma.currency.createMany({
    data: [
      { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
      { code: "USD", name: "Dollar", symbol: "$", minorUnit: 2 },
      { code: "GBP", name: "Pound", symbol: "£", minorUnit: 2, isActive: false },
    ],
  });
});

type Option = {
  id: string;
  key: string;
  name: string;
  isActive: boolean;
  position: number;
  prices: { currencyCode: string; amountMinor: number }[];
  missingCurrencies: string[];
};

describe("POST /admin/gift-packaging — the shop's gift wrapping, with its list, read, edit and delete", () => {
  const send = (
    cookie: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url: `/admin/gift-packaging${url}`,
      headers: { cookie },
      ...(payload === undefined ? {} : { payload: payload as object }),
    });

  it("S1 201 — 🔴 an option with a euro price; the list says it is offered in no dollar basket", async () => {
    const operator = await asAdmin(app, ["shipping:manage"]);
    const created = await send(operator.cookie, "POST", "/", {
      key: "Box",
      name: "Gift box",
      position: 1,
      prices: [{ currencyCode: "EUR", amountMinor: 450 }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const option = (created.json() as { option: Option }).option;
    expect(option).toMatchObject({
      key: "box",
      name: "Gift box",
      isActive: true,
      position: 1,
      prices: [{ currencyCode: "EUR", amountMinor: 450 }],
      // GBP is known but switched off: it is not a currency a basket is in.
      missingCurrencies: ["USD"],
    });

    const row = await prisma.giftPackagingOption.findUniqueOrThrow({
      where: { id: option.id },
      include: { prices: true },
    });
    expect(row).toMatchObject({ organizationId: "org_root", key: "box" });
    expect(row.prices.map((p) => [p.currencyCode, p.amountMinor])).toEqual([["EUR", 450]]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "gift_packaging_option.create", targetId: option.id },
    });
    expect(audit.actorId).toBe(operator.id);

    const list = await send(operator.cookie, "GET", "/");
    expect(list.statusCode).toBe(200);
    expect((list.json() as { options: Option[] }).options.map((o) => o.key)).toEqual(["box"]);
  });

  it("S1b 201 — a price of a currency of large minor amounts, up to what the column holds (#368)", async () => {
    const operator = await asAdmin(app, ["shipping:manage"]);
    const priced = (key: string, amountMinor: number) =>
      send(operator.cookie, "POST", "/", {
        key,
        name: key,
        prices: [{ currencyCode: "EUR", amountMinor }],
      });
    expect((await priced("silk", 2_147_483_647)).statusCode).toBe(201);
    const row = await prisma.giftPackagingPrice.findFirstOrThrow();
    expect(row.amountMinor).toBe(2_147_483_647);
    expectError(await priced("gold", 2_147_483_648), 400, "REQUEST_VALIDATION");
    expect(await prisma.giftPackagingOption.count()).toBe(1);
  });

  it("S2 409 / 400 — a key taken in the shop; a currency twice; a currency the instance does not know", async () => {
    const operator = await asAdmin(app, ["shipping:manage"]);
    expect((await send(operator.cookie, "POST", "/", { key: "box", name: "Box" })).statusCode).toBe(
      201,
    );
    expectError(
      await send(operator.cookie, "POST", "/", { key: "box", name: "Other" }),
      409,
      "CONFLICT",
    );
    const twice = await send(operator.cookie, "POST", "/", {
      key: "bag",
      name: "Bag",
      prices: [
        { currencyCode: "EUR", amountMinor: 100 },
        { currencyCode: "EUR", amountMinor: 200 },
      ],
    });
    expectFieldValidationError(twice, "prices");
    const unknown = await send(operator.cookie, "POST", "/", {
      key: "bag",
      name: "Bag",
      prices: [{ currencyCode: "JPY", amountMinor: 100 }],
    });
    expectFieldValidationError(unknown, "prices");
    // The schema refuses a key that is not a key, before anything is read.
    expectValidationError(
      await send(operator.cookie, "POST", "/", { key: "a b", name: "X" }),
      "key",
    );
    expect(await prisma.giftPackagingOption.count()).toBe(1);
  });

  it("S3 200 — 🔴 an edit's prices replace the old list; an unknown id is 404", async () => {
    const operator = await asAdmin(app, ["shipping:manage"]);
    const { option } = (
      await send(operator.cookie, "POST", "/", {
        key: "box",
        name: "Box",
        prices: [{ currencyCode: "EUR", amountMinor: 450 }],
      })
    ).json() as { option: Option };
    const edited = await send(operator.cookie, "PATCH", `/${option.id}`, {
      isActive: false,
      prices: [{ currencyCode: "USD", amountMinor: 500 }],
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((edited.json() as { option: Option }).option).toMatchObject({
      isActive: false,
      prices: [{ currencyCode: "USD", amountMinor: 500 }],
      missingCurrencies: ["EUR"],
    });
    const prices = await prisma.giftPackagingPrice.findMany({ where: { optionId: option.id } });
    expect(prices.map((p) => [p.currencyCode, p.amountMinor])).toEqual([["USD", 500]]);

    expectError(await send(operator.cookie, "PATCH", "/nope", { name: "X" }), 404, "NOT_FOUND");
    expectError(
      await send(operator.cookie, "PATCH", `/${option.id}`, {}),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S4 200 — a removed option answers as it was, and its prices go with it", async () => {
    const operator = await asAdmin(app, ["shipping:manage"]);
    const { option } = (
      await send(operator.cookie, "POST", "/", {
        key: "box",
        name: "Box",
        prices: [{ currencyCode: "EUR", amountMinor: 450 }],
      })
    ).json() as { option: Option };
    const removed = await send(operator.cookie, "DELETE", `/${option.id}`);
    expect(removed.statusCode).toBe(200);
    expect((removed.json() as { option: Option }).option.key).toBe("box");
    expect(await prisma.giftPackagingOption.count()).toBe(0);
    expect(await prisma.giftPackagingPrice.count()).toBe(0);
    expectError(await send(operator.cookie, "GET", `/${option.id}`), 404, "NOT_FOUND");
  });

  it("S5 401 / 403 — no session; an operator without the shipping capability", async () => {
    const anonymous = await app.inject({ method: "GET", url: "/admin/gift-packaging" });
    expect(anonymous.statusCode).toBe(401);
    const without = await asAdminWithout(app, "shipping:manage");
    const refused = await send(without.cookie, "POST", "/", { key: "box", name: "Box" });
    expect(refused.statusCode).toBe(403);
    expect(await prisma.giftPackagingOption.count()).toBe(0);
  });
});
