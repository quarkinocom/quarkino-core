import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notify: notifyMock.notify,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedClaimWorkflowForTest, seedOrderWorkflowForTest } =
  await import("../../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { asAdmin, asAdminWithCapability, asOperatorIn, asUser } =
  await import("../../helpers/actors.js");

/**
 * The reasons a return is raised for, and a return an operator opens (D6 of
 * #1470).
 *
 * Scenarios: docs/endpoints/scenarios/admin-claims/ (`POST_admin_claims`, and
 * the four of `reasons`).
 */

const BASE = "/admin/claims/reasons";
const DAY_MS = 24 * 60 * 60 * 1000;

let app: FastifyInstance;
let desk: string;
let owner: string;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedClaimWorkflowForTest();
  await seedSellerIdentity();
  vi.clearAllMocks();
  desk = (await asAdmin(app, ["claims:manage"])).cookie!;
  owner = (await asAdminWithCapability(app, ["settings:manage", "claims:manage"])).cookie!;
});

const ask = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  cookie: string | undefined,
  payload?: object,
) =>
  app.inject({
    method,
    url,
    headers: cookie ? { cookie } : {},
    ...(payload ? { payload } : {}),
  });

async function aDeliveredOrder(deliveredAt = new Date()) {
  seq += 1;
  const customer = await asUser(app);
  const order = await makeFiscalOrder({
    number: `ORD-R${String(seq).padStart(4, "0")}`,
    userId: customer.id,
    email: customer.email,
    lines: [
      { title: "Piece", reference: "P", unitPriceMinor: 12200, netMinor: 10000, taxMinor: 2200 },
    ],
  });
  await prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "delivered", locale: "fa" },
  });
  await prisma.orderEvent.create({
    data: { orderId: order.id, type: "delivered", createdAt: deliveredAt },
  });
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
  return { id: order.id, lineId: line.id, customer };
}

const body = (order: { id: string; lineId: string }, reasonKey = "damaged") => ({
  orderId: order.id,
  reasonKey,
  items: [{ orderLineId: order.lineId, quantity: 1, reason: "a crack, by phone" }],
});
const open = (payload: object, cookie: string | undefined = desk) =>
  ask("POST", "/admin/claims", cookie, payload);
const reasonsOf = async (cookie = desk) => (await ask("GET", BASE, cookie)).json().reasons;
const audited = (targetId: string) =>
  prisma.auditLog.findMany({ where: { targetId }, orderBy: { createdAt: "asc" } });

describe("POST /admin/claims/", () => {
  it("🔴 S1b takes the phone of an order with no email, writes to it, and lets go of it on an erasure (#68)", async () => {
    const order = await aDeliveredOrder();
    const phone = "+15550100001";
    await prisma.order.update({ where: { id: order.id }, data: { email: null, phone } });
    const res = await open(body(order));
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { id } = res.json().claim;
    const kept = () => prisma.claim.findUniqueOrThrow({ where: { id } });
    expect(await kept()).toMatchObject({ email: null, phone });
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "claim.raised",
      expect.anything(),
      expect.objectContaining({ user: [phone], addressesByKind: true }),
    );

    const { cookie } = await asAdmin(app, []);
    expect((await ask("DELETE", `/admin/users/${order.customer.id}`, cookie)).statusCode).toBe(204);
    // The return stays; the number goes, and the row still holds a contact.
    expect(await kept()).toMatchObject({ phone: null, email: expect.stringContaining("@") });
  });

  it("S1 S2 opens it as the customer's, without evidence, and tells them", async () => {
    const order = await aDeliveredOrder();
    const res = await open({ ...body(order), note: "Called at nine" });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    const { claim } = res.json();
    expect(claim).toMatchObject({
      orderId: order.id,
      reasonKey: "damaged",
      stateKey: "raised",
      note: "Called at nine",
      deadlineAt: expect.any(String),
      evidenceAssetIds: [],
      items: [{ claimedReason: "a crack, by phone", requestedQty: 1 }],
    });
    const row = await prisma.claim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(row).toMatchObject({ userId: order.customer.id, locale: "fa" });
    expect(notifyMock.notify).toHaveBeenCalledWith(
      "claim.raised",
      expect.objectContaining({ claimNumber: claim.claimNumber }),
      expect.objectContaining({ user: [order.customer.email], locale: "fa" }),
    );
    const mine = await ask("GET", `/me/orders/${order.id}/claims`, order.customer.cookie!);
    expect(mine.json().claims.map((row: { id: string }) => row.id)).toEqual([claim.id]);
    expect(await audited(claim.id)).toMatchObject([
      {
        action: "claim.raised_at_desk",
        targetType: "claim",
        metadata: {
          claimNumber: claim.claimNumber,
          orderId: order.id,
          reasonKey: "damaged",
          items: 1,
        },
      },
    ]);
  });

  it("S3 S4 holds the customer's own rules: one claim per piece, and the window", async () => {
    const order = await aDeliveredOrder();
    expect((await open(body(order))).statusCode).toBe(201);
    const again = await open(body(order));
    expect(again.statusCode).toBe(409);
    expect(again.json().error.key).toBe("claim.item_already_claimed");
    const late = await open(body(await aDeliveredOrder(new Date(Date.now() - 31 * DAY_MS))));
    expect(late.statusCode).toBe(409);
    expect(late.json().error.key).toBe("claim.window_closed");
    expect(await prisma.claim.count()).toBe(1);
  });

  it("🔴 S9 refuses an order nobody has placed, and writes nothing", async () => {
    const order = await aDeliveredOrder();
    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "draft" } });
    await prisma.claimReason.update({ where: { key: "damaged" }, data: { deadlineDays: null } });
    const res = await open(body(order));
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.key).toBe("claim.not_eligible");
    expect(await prisma.claim.count()).toBe(0);
    expect(notifyMock.notify).not.toHaveBeenCalled();
  });

  it("🔴 S10 of claims raised at once for one piece, one is raised", async () => {
    const order = await aDeliveredOrder();
    const codes = (await Promise.all([1, 2, 3, 4].map(() => open(body(order))))).map(
      (res) => res.statusCode,
    );
    expect(codes.sort()).toEqual([201, 409, 409, 409]);
    expect(await prisma.claim.count()).toBe(1);
  });

  it("S5 S6 S7 S8 refuses what it does not know, and whoever may not", async () => {
    const order = await aDeliveredOrder();
    expect((await open({ ...body(order), orderId: "none" })).statusCode).toBe(404);
    expect((await open(body(order, "none"))).statusCode).toBe(404);
    await prisma.claimReason.update({ where: { key: "damaged" }, data: { isActive: false } });
    expect((await open(body(order))).statusCode).toBe(404);
    expect((await open({ ...body(order), evidenceAssetIds: [] })).statusCode).toBe(400);
    expect((await open({ ...body(order), items: [] })).statusCode).toBe(400);
    expect((await open(body(order, "withdrawal"), "")).statusCode).toBe(401);
    const orders = (await asAdmin(app, ["orders:manage"])).cookie;
    expect((await open(body(order, "withdrawal"), orders)).statusCode).toBe(403);
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    await prisma.order.update({ where: { id: order.id }, data: { organizationId: other.id } });
    const elsewhere = await open(body(order, "withdrawal"));
    expect(elsewhere.statusCode).toBe(404);
    expect(elsewhere.json().error.key).toBe("order.not_found");
    expect(await prisma.claim.count()).toBe(0);
  });
});

describe("GET /admin/claims/reasons", () => {
  it("S1 lists every reason with its rules, in order, the switched-off ones too", async () => {
    await prisma.claimReason.update({ where: { key: "damaged" }, data: { isActive: false } });
    const reasons = await reasonsOf();
    expect(reasons.map((reason: { key: string }) => reason.key)).toEqual([
      "withdrawal",
      "damaged",
      "not_as_described",
      "authenticity",
      "wrong_item",
    ]);
    expect(reasons[1]).toEqual({
      id: expect.any(String),
      key: "damaged",
      name: "Arrived damaged",
      nameKey: "claim.reason.damaged",
      deadlineDays: 30,
      requiresEvidence: true,
      restocks: false,
      isActive: false,
      isSystem: true,
      sortOrder: 20,
    });
  });

  it("S2 is for whoever reads the queue", async () => {
    expect((await ask("GET", BASE, undefined)).statusCode).toBe(401);
    const orders = (await asAdmin(app, ["orders:manage"])).cookie;
    expect((await ask("GET", BASE, orders)).statusCode).toBe(403);
  });
});

describe("POST /admin/claims/reasons", () => {
  it("S1 S2 adds one a customer may pick, and a key only once", async () => {
    const res = await ask("POST", BASE, owner, {
      key: "too_small",
      name: "Too small",
      deadlineDays: null,
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
    expect(res.json().reason).toMatchObject({
      key: "too_small",
      name: "Too small",
      nameKey: null,
      deadlineDays: null,
      requiresEvidence: false,
      restocks: true,
      isActive: true,
      isSystem: false,
    });
    const order = await aDeliveredOrder();
    expect((await open(body(order, "too_small"))).statusCode).toBe(201);
    const again = await ask("POST", BASE, owner, {
      key: "too_small",
      name: "Again",
      deadlineDays: null,
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.key).toBe("claim.reason_key_taken");
    expect(await audited("too_small")).toMatchObject([
      { action: "claim_reason.create", metadata: { after: { name: "Too small" } } },
    ]);
  });

  it("S3 S4 S5 refuses a bad key, a bad rule, and the desk", async () => {
    const codes = [];
    for (const [payload, cookie] of [
      [{ key: "Too-Small", name: "x", deadlineDays: null }, owner],
      [{ key: "ok", name: "x", deadlineDays: -1 }, owner],
      [{ key: "ok", name: "x", isSystem: true }, owner],
      [{ key: "ok", name: "x", deadlineDays: null }, ""],
      [{ key: "ok", name: "x", deadlineDays: null }, desk],
    ] as const) {
      codes.push((await ask("POST", BASE, cookie, payload)).statusCode);
    }
    expect(codes).toEqual([422, 400, 400, 401, 403]);
    expect(await prisma.claimReason.count()).toBe(5);
  });
});

describe("the reasons are the instance's", () => {
  it("🔴 an operator of another organisation reads them and changes none", async () => {
    const organization = await prisma.organization.create({
      data: { key: "other", name: "Other" },
    });
    const operator = await asOperatorIn(app, organization, ["settings:manage", "claims:manage"]);
    const there = (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: object) =>
      app.inject({ method, url, headers: operator.headers, ...(payload ? { payload } : {}) });
    const before = await prisma.claimReason.findMany({ orderBy: { key: "asc" } });

    expect((await there("GET", BASE)).statusCode).toBe(200);
    for (const res of [
      await there("POST", BASE, { key: "theirs", name: "x", deadlineDays: 1 }),
      await there("PATCH", `${BASE}/damaged`, { isActive: false }),
      await there("DELETE", `${BASE}/damaged`),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
      expect(res.json().error.key).toBe("claim.reasons_are_the_instances");
    }
    expect(await prisma.claimReason.findMany({ orderBy: { key: "asc" } })).toEqual(before);
  });
});

describe("PATCH /admin/claims/reasons/{key}", () => {
  it("S1 S2 changes a shipped reason, and a sync leaves it changed", async () => {
    const res = await ask("PATCH", `${BASE}/withdrawal`, owner, { deadlineDays: 30, name: "Back" });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json().reason).toMatchObject({ deadlineDays: 30, name: "Back", nameKey: null });
    expect(await audited("withdrawal")).toMatchObject([
      {
        action: "claim_reason.update",
        metadata: {
          before: { deadlineDays: 14, name: "Right of withdrawal" },
          after: { deadlineDays: 30, name: "Back" },
        },
      },
    ]);
    await seedClaimWorkflowForTest();
    expect((await reasonsOf())[0]).toMatchObject({
      key: "withdrawal",
      deadlineDays: 30,
      name: "Back",
      nameKey: null,
    });
  });

  it("S1 keeps the translation of a name it did not change", async () => {
    const res = await ask("PATCH", `${BASE}/damaged`, owner, { deadlineDays: null });
    expect(res.json().reason).toMatchObject({
      deadlineDays: null,
      nameKey: "claim.reason.damaged",
    });
  });

  it("S3 switches one off for customers, and the claims that name it stand", async () => {
    const order = await aDeliveredOrder();
    const id = (await open(body(order))).json().claim.id;
    await ask("PATCH", `${BASE}/damaged`, owner, { isActive: false });
    const pick = await ask("GET", "/me/returns/reasons", order.customer.cookie!);
    expect(pick.statusCode).toBe(200);
    expect(pick.json().reasons.map((reason: { key: string }) => reason.key)).not.toContain(
      "damaged",
    );
    const claim = await ask("GET", `/admin/claims/${id}`, desk);
    expect(claim.json().claim).toMatchObject({ reasonKey: "damaged" });
  });

  it("S4 S5 S6 refuses a key there is none of, an empty change, and the desk", async () => {
    const patch = async (key: string, payload: object, cookie: string) =>
      (await ask("PATCH", `${BASE}/${key}`, cookie, payload)).statusCode;
    expect(await patch("none", { name: "x" }, owner)).toBe(404);
    expect(await patch("damaged", {}, owner)).toBe(400);
    expect(await patch("damaged", { key: "other" }, owner)).toBe(400);
    expect(await patch("damaged", { name: "x" }, "")).toBe(401);
    expect(await patch("damaged", { name: "x" }, desk)).toBe(403);
  });
});

describe("DELETE /admin/claims/reasons/{key}", () => {
  const remove = (key: string, cookie = owner) => ask("DELETE", `${BASE}/${key}`, cookie);

  it("S1 S2 S3 deletes one nobody used, and no other", async () => {
    await ask("POST", BASE, owner, { key: "unused", name: "Unused", deadlineDays: null });
    await ask("POST", BASE, owner, { key: "used", name: "Used", deadlineDays: null });
    const order = await aDeliveredOrder();
    expect((await open(body(order, "used"))).statusCode).toBe(201);
    expect((await remove("unused")).statusCode).toBe(204);
    expect((await audited("unused")).at(-1)).toMatchObject({
      action: "claim_reason.delete",
      metadata: { before: { name: "Unused" } },
    });
    const used = await remove("used");
    expect(used.statusCode).toBe(409);
    expect(used.json().error.key).toBe("claim.reason_in_use");
    const shipped = await remove("damaged");
    expect(shipped.statusCode).toBe(409);
    expect(shipped.json().error.key).toBe("claim.reason_system");
    const keys = (await reasonsOf()).map((reason: { key: string }) => reason.key);
    expect(keys).toContain("used");
    expect(keys).toContain("damaged");
    expect(keys).not.toContain("unused");
  });

  it("S4 S5 refuses a key there is none of, and the desk", async () => {
    expect((await remove("none")).statusCode).toBe(404);
    expect((await remove("damaged", "")).statusCode).toBe(401);
    expect((await remove("damaged", desk)).statusCode).toBe(403);
  });
});
