import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

/** Round 2 of the price-list edit and its audit rows (F-469, F-631). */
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
    url: `/admin/commerce${url}`,
    headers: { cookie },
    ...(payload === undefined ? {} : { payload }),
  } as never);

const makeList = async (over: Record<string, unknown> = {}) =>
  (
    await call("POST", "/price-lists", {
      key: "wholesale-eur",
      name: "Wholesale (EUR)",
      currencyCode: "EUR",
      ...over,
    })
  ).json().priceList as { id: string };

describe("PATCH /admin/commerce/price-lists/{id} — F-469: the group and the window are checked", () => {
  it("🔴 404s for a group that does not exist, and changes nothing", async () => {
    const list = await makeList();
    const res = await call("PATCH", `/price-lists/${list.id}`, { groupId: "no-such-group" });
    expect(res.statusCode).toBe(404);
    expect(
      (await prisma.priceList.findUniqueOrThrow({ where: { id: list.id } })).groupId,
    ).toBeNull();
  });

  it("🔴 422s for a new end before the stored start", async () => {
    const list = await makeList({ validFrom: "2027-03-01T00:00:00.000Z" });
    const res = await call("PATCH", `/price-lists/${list.id}`, {
      validTo: "2027-02-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(422);
    expect(Object.keys(res.json().error.details.fields)).toEqual(["validTo"]);
  });

  it("🔴 422s for a new start after the stored end", async () => {
    const list = await makeList({ validTo: "2027-03-01T00:00:00.000Z" });
    const res = await call("PATCH", `/price-lists/${list.id}`, {
      validFrom: "2027-04-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(422);
  });

  it("accepts an edit of one end that stays after the other", async () => {
    const list = await makeList({ validFrom: "2027-03-01T00:00:00.000Z" });
    const res = await call("PATCH", `/price-lists/${list.id}`, {
      validTo: "2027-05-01T00:00:00.000Z",
    });
    expect(res.statusCode).toBe(200);
  });
});

describe("POST/PATCH/DELETE /admin/commerce/price-lists — F-631: the audit rows are the list's own", () => {
  it("🔴 a list's rows have the price-list target type, and a delete's row holds the key", async () => {
    const list = await makeList();
    await call("PATCH", `/price-lists/${list.id}`, { priority: 3 });
    expect((await call("DELETE", `/price-lists/${list.id}`)).statusCode).toBe(204);
    const rows = await prisma.auditLog.findMany({
      where: { targetId: list.id },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.map((r) => r.targetType)).toEqual(["price_list", "price_list", "price_list"]);
    expect(rows[2]!.metadata).toMatchObject({ key: "wholesale-eur", deleted: true });
    const found = await prisma.auditLog.findMany({
      where: { targetType: "price_list", metadata: { path: ["key"], equals: "wholesale-eur" } },
    });
    expect(found).toHaveLength(3);
  });
});
