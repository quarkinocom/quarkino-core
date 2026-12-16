import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import type { Capability } from "../../../src/services/authz/capabilities.js";

/**
 * The handover surface, and the one thing it must never say (#280, M50 T50.7).
 *
 * 🔴 AC 8 IS AN ABSENCE, AND AN ABSENCE HAS TO BE ASSERTED IN BOTH DIRECTIONS.
 *
 * The customer's read must carry `handedOverAt` and must NOT carry
 * `handedOverTo` (D50.7). A projection that dropped BOTH would satisfy a test
 * that only checks the name is gone, and it would be a regression nobody would
 * notice for months — the customer silently loses the delivery date. So the
 * presence and the absence are asserted on the same response body, and the
 * admin's read of the SAME order is asserted to carry both, which is what makes
 * this a disclosure boundary rather than a column that was never populated.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
const { bustSaleRulesCache } = await import("../../../src/lib/cache/sale-rules-cache.js");
const { DEFAULT_ORDER_BACKDATE_MAX_DAYS } =
  await import("../../../src/services/commerce/commerce-settings.js");

let app: FastifyInstance;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  vi.clearAllMocks();
});

/** An admin whose role grants exactly the listed capabilities. */
/**
 * A one-off admin holding exactly these capabilities.
 *
 * 🔴 `Capability`, not `string[]` (#1069). Three files carry a copy of this
 * helper and all three typed it `string[]`, so `orders:view` and
 * `reports:manage` — neither of which exists — were granted here and silently
 * dropped by `resolveCapabilities`, leaving a least-privilege test whose actor
 * held nothing. `test/helpers/actors.ts` has had the right type all along; the
 * copies lost it. With the type back, the next invented capability is a compile
 * error rather than a false pass.
 */
async function actorGranting(
  capabilities: readonly Capability[],
): Promise<{ cookie: string; id: string }> {
  seq += 1;
  const user = await prisma.user.create({
    data: { email: `gate-${seq}-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  const role = await prisma.role.create({
    data: {
      key: `k_${Math.random().toString(36).slice(2)}`,
      name: "Custom",
      level: 40,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  await invalidateUser(user.id);
  return { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, id: user.id };
}

/** A delivered order that belongs to a real customer, and that customer. */
async function deliveredOrder(organizationId: string = ROOT_ORGANIZATION_ID) {
  seq += 1;
  const customer = await prisma.user.create({
    data: { email: `buyer-${seq}-${Math.random().toString(36).slice(2)}@x.com` },
  });
  const order = await createOrder({
    organizationId,
    userId: customer.id,
    email: customer.email!,
    subtotalCents: 10000,
    discountCents: 0,
    shippingCents: 0,
    totalCents: 10000,
    netCents: 8197,
    vatCents: 1803,
    shippingVatInclusive: true,
    giftPackaging: false,
    deliveryType: "HOME_DELIVERY",
    lines: [{ productEntryId: null, title: "Bag", reference: `R-${seq}`, unitPriceCents: 10000 }],
  });
  const updated = await prisma.order.update({
    where: { id: order.id },
    data: { stateKey: "delivered", paymentStatus: "PAID", paidAt: new Date(), paidCents: 10000 },
  });
  return {
    order: updated,
    customerCookie: `access_token=${app.jwt.sign({ userId: customer.id })}`,
  };
}

describe("POST /admin/orders/{id}/handover — recording a handover over HTTP (#280)", () => {
  it("records the three facts and echoes them back to the operator", async () => {
    const { cookie, id } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const response = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });

    expect(response.statusCode, response.body).toBe(200);
    const body = response.json().order;
    expect(body.handedOverTo).toBe("Marco Bianchi");
    expect(body.handedOverAt).toBeTruthy();
    // From the SESSION, never from the body — see the next test.
    expect(body.handedOverByUserId).toBe(id);
  });

  it("🔒 AC8 — the customer sees WHEN it was handed over and not to WHOM", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order, customerCookie } = await deliveredOrder();

    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });

    const mine = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}`,
      headers: { cookie: customerCookie },
    });
    expect(mine.statusCode, mine.body).toBe(200);
    const customerOrder = mine.json().order;

    // Both directions, on one body. The absence alone would be satisfied by a
    // projection that lost the delivery date too.
    expect(customerOrder.handedOverAt).toBeTruthy();
    expect(customerOrder).not.toHaveProperty("handedOverTo");
    expect(customerOrder).not.toHaveProperty("handedOverByUserId");
    // And not merely absent from the parsed object — absent from the bytes, so
    // a null-valued property would fail this too.
    expect(mine.body).not.toContain("Marco Bianchi");

    // The same order, read by an operator, carries the name. Without this the
    // test above passes on a column that was never written.
    const theirs = await app.inject({
      method: "GET",
      url: `/admin/orders/${order.id}`,
      headers: { cookie },
    });
    expect(theirs.statusCode, theirs.body).toBe(200);
    expect(theirs.json().order.handedOverTo).toBe("Marco Bianchi");
    expect(theirs.json().order.handedOverAt).toBeTruthy();
  });

  it("🔒 AC8 — the customer's LIST of orders does not carry the name either", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order, customerCookie } = await deliveredOrder();
    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });

    const list = await app.inject({
      method: "GET",
      url: "/me/orders",
      headers: { cookie: customerCookie },
    });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.body).not.toContain("Marco Bianchi");
    expect(list.json().orders[0].handedOverAt).toBeTruthy();
  });

  it("refuses an attribution chosen by the caller", async () => {
    const { cookie, id } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const response = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverByUserId: "somebody-else" },
    });

    // The body schema is closed, so this is a 400 at the wire rather than a
    // silently ignored field: an attribution a caller can supply and have
    // dropped is one somebody will believe they set.
    expect(response.statusCode, response.body).toBe(400);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverByUserId).toBeNull();
    expect(id).not.toBe("somebody-else");
  });

  it("refuses a blank recipient at the wire, and a draft at the service", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const blank = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "" },
    });
    expect(blank.statusCode).toBe(400);

    // Whitespace passes `minLength` and is caught a layer down — the two layers
    // answer different questions and both are asserted rather than assumed to
    // overlap.
    const spaces = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "   " },
    });
    expect(spaces.statusCode).toBe(422);

    await prisma.order.update({ where: { id: order.id }, data: { stateKey: "draft" } });
    const draft = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });
    expect(draft.statusCode).toBe(409);
  });

  it("audits the handover without copying the recipient's name into the entry", async () => {
    const { cookie, id } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });

    const entries = await prisma.auditLog.findMany({
      where: { action: "order.handover", targetId: order.id },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorId).toBe(id);
    // The audit log is readable by more operators than hold the order's
    // personal-data capability, so the name stays out of it. Asserted over the
    // serialised row, not over one key.
    expect(JSON.stringify(entries[0]!.metadata)).not.toContain("Marco Bianchi");
  });

  it("refuses an operator who does not hold orders.process", async () => {
    // 🔴 `claims:manage`, not a made-up `orders:view` (#1069). The grant here
    // was a capability that does not exist: `RoleCapability.capability` is free
    // text and `resolveCapabilities` drops anything outside `CAPABILITIES`, so
    // the actor held NOTHING and collected the refusal any stranger collects.
    // The test's own name is about an operator who may READ an order and may
    // not process one, and this is the actor that is actually that:
    // `claims:manage` carries `readOnlyResources: ["orders"]`, so it expands to
    // `orders.view/list/search/report/export` and to no write on `orders` at
    // all. The 403 below is now the SPLIT refusing, not the gate.
    const { cookie } = await actorGranting(["claims:manage"]);
    const { order } = await deliveredOrder();

    const response = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });
    expect(response.statusCode).toBe(403);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverTo).toBeNull();
  });
});

/**
 * The rest of the surface (M30 T30.131, #775).
 *
 * The seven tests above cover the three facts, the disclosure boundary and the
 * two refusals that were the point of #280. What they do not cover is the part
 * of this endpoint that behaves like every other admin write — the status
 * classes — and the two rules the description above the route CLAIMS:
 *
 *   "Recording it again amends it and leaves both readings in the order's
 *    change history. A backdated handover is bounded by the same window the
 *    desk applies to `effectiveAt`."
 *
 * Both are asserted here, at the wire and through the endpoint that reads the
 * history, rather than against `changeRecord.count()` — a global count passes
 * on a row written about a different order, and this file makes several.
 */
const daysAgo = (n: number): Date => new Date(Date.now() - n * 86_400_000);

/** The order as an operator reads it back — the round-trip surface for this endpoint. */
async function readBack(cookie: string, orderId: string): Promise<Record<string, unknown>> {
  const response = await app.inject({
    method: "GET",
    url: `/admin/orders/${orderId}`,
    headers: { cookie },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().order;
}

/** One order's own change records, newest first, as the admin history endpoint serves them. */
async function historyOf(cookie: string, orderId: string): Promise<HistoryRow[]> {
  const response = await app.inject({
    method: "GET",
    url: `/admin/history/order/${orderId}`,
    headers: { cookie },
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json().changes as HistoryRow[];
}

interface HistoryField {
  field: string;
  valuesRecorded: boolean;
  oldValue: string | null;
  newValue: string | null;
}
interface HistoryRow {
  operation: string;
  actorId: string;
  changes: HistoryField[];
}

const fieldIn = (row: HistoryRow, field: string): HistoryField | undefined =>
  row.changes.find((c) => c.field === field);

describe("POST /admin/orders/{id}/handover — the rest of the surface (T30.131)", () => {
  it("S2 — stores the name trimmed and the instant as the moment it names", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    // The same instant written in a zone two hours ahead of UTC. An endpoint
    // that read the wall-clock digits instead of the instant would store
    // 12:00 rather than 10:00 and pass any assertion phrased on the string it
    // was given.
    const instant = daysAgo(3);
    const withOffset = new Date(instant.getTime() + 2 * 3_600_000)
      .toISOString()
      .replace("Z", "+02:00");

    const response = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "  Marco Bianchi  ", handedOverAt: withOffset },
    });
    expect(response.statusCode, response.body).toBe(200);

    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverTo).toBe("Marco Bianchi");
    expect(row.handedOverAt?.toISOString()).toBe(instant.toISOString());

    // And through the read an operator actually uses, not only the column.
    const readable = await readBack(cookie, order.id);
    expect(readable.handedOverTo).toBe("Marco Bianchi");
    expect(readable.handedOverAt).toBe(instant.toISOString());
  });

  it("🔴 S3 — an amend leaves both readings on THAT order's change history", async () => {
    const first = await actorGranting(["orders:manage"]);
    const second = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();
    // A second order handed over in the same test, so a history read that
    // ignored its target would have somebody else's rows to trip over.
    const decoy = await deliveredOrder();
    await app.inject({
      method: "POST",
      url: `/admin/orders/${decoy.order.id}/handover`,
      headers: { cookie: first.cookie },
      payload: { handedOverTo: "Someone Else" },
    });

    const monday = daysAgo(3);
    const wednesday = daysAgo(1);
    for (const [actor, to, at] of [
      [first, "Marco Bianchi", monday],
      [second, "Giulia Ferri", wednesday],
    ] as const) {
      const response = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/handover`,
        headers: { cookie: actor.cookie },
        payload: { handedOverTo: to, handedOverAt: at.toISOString() },
      });
      // A second handover AMENDS. It is not a conflict and not a no-op: the
      // first entry can simply be wrong, which is why the history matters.
      expect(response.statusCode, response.body).toBe(200);
    }

    const rows = await historyOf(first.cookie, order.id);
    expect(rows, "one row per recording, and only this order's").toHaveLength(2);
    const [newest, oldest] = rows as [HistoryRow, HistoryRow];

    // The WHEN carries its values, which is the whole point of AC3: "it said
    // Monday and now it says Wednesday" is answerable.
    expect(fieldIn(oldest, "handedOverAt")).toMatchObject({
      valuesRecorded: true,
      oldValue: null,
      newValue: monday.toISOString(),
    });
    expect(fieldIn(newest, "handedOverAt")).toMatchObject({
      valuesRecorded: true,
      oldValue: monday.toISOString(),
      newValue: wednesday.toISOString(),
    });

    // So does the operator who gave the goods — and it moved, because the
    // second recording was somebody else's.
    expect(fieldIn(newest, "handedOverByUserId")).toMatchObject({
      valuesRecorded: true,
      oldValue: first.id,
      newValue: second.id,
    });

    // 🔒 The recipient does NOT, and the withholding is itself recorded. A
    // registry that quietly stopped tracking the column would leave the field
    // absent here; one that started recording its values would leave a third
    // party's name in a table that outlives the customer's erasure. Both are
    // failures, and `valuesRecorded: false` with the field PRESENT is the only
    // passing shape.
    for (const row of [oldest, newest]) {
      const name = fieldIn(row, "handedOverTo");
      expect(name, "the recipient must still be TRACKED").toBeDefined();
      expect(name).toMatchObject({ valuesRecorded: false, oldValue: null, newValue: null });
    }
    const serialised = JSON.stringify(rows);
    expect(serialised).not.toContain("Marco Bianchi");
    expect(serialised).not.toContain("Giulia Ferri");
  });

  it("S4 — an amend audits twice, and neither entry carries the name", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();
    for (const to of ["Marco Bianchi", "Giulia Ferri"]) {
      await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/handover`,
        headers: { cookie },
        payload: { handedOverTo: to },
      });
    }

    const entries = await prisma.auditLog.findMany({
      where: { action: "order.handover", targetId: order.id },
      orderBy: { createdAt: "asc" },
    });
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry.metadata).toHaveProperty("handedOverAt");
      expect(JSON.stringify(entry.metadata)).not.toContain("Marco");
      expect(JSON.stringify(entry.metadata)).not.toContain("Giulia");
    }
  });

  it("S5 — a handover in the future is refused outright, not bounded", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const response = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: {
        handedOverTo: "Marco Bianchi",
        handedOverAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
    });

    expect(response.statusCode, response.body).toBe(422);
    const error = response.json().error;
    expect(error.code).toBe("VALIDATION_FAILED");
    // Named, so the panel can put the message under the field the operator got
    // wrong rather than at the top of the form.
    expect(error.details.fields).toHaveProperty("handedOverAt");
    // A refusal is not evidence that nothing happened; the row says that.
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverAt).toBeNull();
    expect(row.handedOverTo).toBeNull();
  });

  it("S6 — the backdating window refuses beyond it and accepts inside it", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const beyond = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverAt: daysAgo(31).toISOString() },
    });
    expect(beyond.statusCode, beyond.body).toBe(422);
    expect(beyond.json().error.details.fields).toHaveProperty("handedOverAt");
    // The refusal REPORTS the window rather than merely applying it — an
    // operator told "too old" and not told how old is left guessing.
    expect(beyond.json().error.details.fields.handedOverAt).toContain(
      String(DEFAULT_ORDER_BACKDATE_MAX_DAYS),
    );
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).handedOverAt,
    ).toBeNull();

    // Both sides of the boundary. A refusal alone is satisfied by an endpoint
    // that refuses every backdate.
    const inside = daysAgo(29);
    const within = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverAt: inside.toISOString() },
    });
    expect(within.statusCode, within.body).toBe(200);
    expect(
      (
        await prisma.order.findUniqueOrThrow({ where: { id: order.id } })
      ).handedOverAt?.toISOString(),
    ).toBe(inside.toISOString());

    // 🔴 What this does NOT prove: that the window is the same OBJECT the desk
    // applies to `effectiveAt` rather than a second constant that happens to
    // hold 30. The lever that would have told them apart does not work — see
    // the skipped scenario below and #1059.
  });

  it("🔴 S7 — the window moves when the shop's rule moves (#1059)", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { order_backdate_max_days: 60 } } },
      },
    });
    await bustSaleRulesCache();

    // 🔴 This scenario was skipped against #1059 and is the reason the issue
    // existed. `order_backdate_max_days` was registered on NO sale panel and in
    // no legacy key set, so `resolveSaleRules` never carried the key — the rule
    // above resolved to nothing and `getOrderBackdateMaxDays` answered its code
    // default for ever, on every instance including white-label ones. The key
    // now belongs to the `order_desk` panel, so a shop's rule reaches the door.
    //
    // Under a 60-day window a 45-day-old handover is ordinary.
    const widened = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverAt: daysAgo(45).toISOString() },
    });
    expect(widened.statusCode, widened.body).toBe(200);

    // And it is a WINDOW, not a switch: 61 days is still outside it. Without
    // this, a repair that simply stopped bounding anything would pass.
    const beyond = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverAt: daysAgo(61).toISOString() },
    });
    expect(beyond.statusCode, beyond.body).toBe(422);
    // The refusal names the SHOP's figure, which is the other half of the proof:
    // a hard-coded 30 could not produce this sentence.
    expect(beyond.json().error.message).toContain("60 days");
  });

  it("🔴 S7b — zero means backdating is OFF, not 'use the default' (#1059)", async () => {
    // `getOrderBackdateMaxDays`'s own comment has always said "an owner who
    // wants it off sets the bound to ZERO" — care spent on a value nothing could
    // supply. The reader accepts `>= 0` where its money-bound neighbours floor
    // at a positive number, and this is why.
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { order_backdate_max_days: 0 } } },
      },
    });
    await bustSaleRulesCache();

    // One day back is refused where the 30-day default would have allowed it —
    // so zero cannot be being read as "unset".
    const yesterday = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverAt: daysAgo(1).toISOString() },
    });
    expect(yesterday.statusCode, yesterday.body).toBe(422);
    expect(yesterday.json().error.message).toContain("0 days");

    // And "off" is off, not broken: today still records.
    const today = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });
    expect(today.statusCode, today.body).toBe(200);
  });

  it("S9 — an over-long recipient and an undeclared field are refused by name", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const tooLong = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "x".repeat(201) },
    });
    expect(tooLong.statusCode, tooLong.body).toBe(400);
    expect(tooLong.json().error.code).toBe("REQUEST_VALIDATION");
    expect(tooLong.json().error.details.fields).toHaveProperty("handedOverTo");

    // 200 exactly is inside. Without this the length rule is satisfied by one
    // that refuses every name.
    const atTheLimit = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "x".repeat(200) },
    });
    expect(atTheLimit.statusCode, atTheLimit.body).toBe(200);

    const undeclared = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi", handedOverOn: "2026-09-10T00:00:00.000Z" },
    });
    expect(undeclared.statusCode, undeclared.body).toBe(400);
    // Named, because a near-miss on a real field name is the mistake somebody
    // actually makes and a generic refusal does not help them find it.
    expect(undeclared.json().error.details.fields).toHaveProperty("handedOverOn");
  });

  it("S10 — a date-shaped string that is not a date is refused at the wire", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    // 30 February and month 13 are syntactically well-formed and do not exist;
    // a bare date carries no time. All three are refused by the SCHEMA, which
    // is why the service's own `handed_over_at_invalid` never fires here —
    // that branch is reached only by the integration test, which calls the
    // service directly. Pinned so a change to either layer is legible.
    for (const value of ["2026-02-30T00:00:00.000Z", "2026-13-01T00:00:00.000Z", "2026-09-10"]) {
      const response = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/handover`,
        headers: { cookie },
        payload: { handedOverTo: "Marco Bianchi", handedOverAt: value },
      });
      expect(response.statusCode, `${value} → ${response.body}`).toBe(400);
      expect(response.json().error.code).toBe("REQUEST_VALIDATION");
      expect(response.json().error.details.fields).toHaveProperty("handedOverAt");
    }
    expect(
      (await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).handedOverAt,
    ).toBeNull();
  });

  it("S11 — no session, and a garbage token, are both 401", async () => {
    const { order } = await deliveredOrder();
    const payload = { handedOverTo: "Marco Bianchi" };

    for (const headers of [undefined, { cookie: "access_token=garbage-not-a-token" }]) {
      const response = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/handover`,
        ...(headers ? { headers } : {}),
        payload,
      });
      expect(response.statusCode, response.body).toBe(401);
      expect(response.json().error.code).toBe("UNAUTHORIZED");
    }
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverTo).toBeNull();
  });

  it("S13 — an order that was never issued is a 404 in the standard envelope", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);

    const response = await app.inject({
      method: "POST",
      url: "/admin/orders/no-such-order-id/handover",
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });
    expect(response.statusCode, response.body).toBe(404);
    expect(response.json().error.code).toBe("NOT_FOUND");
  });

  it("S17 — the refusals are translated, and carry the window in the reader's language", async () => {
    const { cookie } = await actorGranting(["orders:manage"]);
    const { order } = await deliveredOrder();

    const tooOld = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie, "accept-language": "fa" },
      payload: { handedOverTo: "Marco Bianchi", handedOverAt: daysAgo(45).toISOString() },
    });
    expect(tooOld.statusCode, tooOld.body).toBe(422);
    expect(tooOld.headers["content-language"]).toBe("fa");
    const message = tooOld.json().error.details.fields.handedOverAt as string;
    // Translated, and not merely a different string: the English is absent and
    // the interpolated window is present, so a message that lost its params
    // fails here rather than reading plausibly.
    expect(message).not.toContain("This shop allows");
    expect(message).toContain(String(DEFAULT_ORDER_BACKDATE_MAX_DAYS));

    const blank = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie, "accept-language": "fa" },
      payload: { handedOverTo: "   " },
    });
    expect(blank.statusCode, blank.body).toBe(422);
    expect(blank.json().error.details.fields.handedOverTo).not.toContain("Say who");
  });

  it("S18 — another organisation's order is a 404, and keeps its own column (#1052)", async () => {
    const other = await prisma.organization.create({
      data: { key: `other-${Math.random().toString(36).slice(2)}`, name: "Another Boutique" },
    });
    const { order } = await deliveredOrder(other.id);
    const { cookie } = await actorGranting(["orders:manage"]);

    const response = await app.inject({
      method: "POST",
      url: `/admin/orders/${order.id}/handover`,
      headers: { cookie },
      payload: { handedOverTo: "Marco Bianchi" },
    });

    // `recordOrderHandover` used to resolve the order by id with no
    // organisation clause (#1052), so an operator of one tenant wrote a third
    // party's name onto another tenant's order — a WRITE of personal data
    // across the boundary, where #1052 was filed for a read.
    expect(response.statusCode, response.body).toBe(404);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row.handedOverTo).toBeNull();
    expect(row.organizationId).toBe(other.id);
  });
});
