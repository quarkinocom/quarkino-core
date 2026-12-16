import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

/**
 * The seven bounds a shop could not set (#1059).
 *
 * 🔴 THE DEFECT. `resolveSaleRules` answers from `type rule → legacy setting →
 * panel default`, and the set of keys it even considers is built from the live
 * panels' fields plus the legacy map. Seven keys were read out of that bundle by
 * `commerce-settings.ts` and were in neither, so the resolver never carried
 * them: whatever an operator wrote, the reader's own code default was the only
 * value any instance could ever see. Not a wrong value — an unreachable one.
 *
 * Two of the seven bound MONEY an operator may type onto an order (€5,000 a
 * line, €20,000 an order) and cannot be lowered by a shop selling €200 pieces or
 * raised by one selling €2m pieces. One is a backdating window whose own reader
 * comment says _"an owner who wants it off sets the bound to ZERO"_ — an
 * instruction nobody could follow.
 *
 * §6.3 asked: panel them, or declare them code-only? Answered **panel all
 * seven**, and the plan's own sentence is why — _half is the one answer that
 * cannot be right_. Every one of these readers already took a `typeKey` and
 * already called `resolveSaleRules(PRODUCT_TYPE_KEY)`, which is the previous
 * author saying these are per-shop selling rules. Only the panel was missing.
 *
 * ## What this file asserts, and what it deliberately leaves elsewhere
 *
 * Here: that each key is a **field with its type and its bounds**, and that a
 * write through the real admin door **moves the reader's answer**. That is the
 * claim the defect falsified, stated once for all seven.
 *
 * Elsewhere, at the doors that motivated the issue:
 * `test/endpoint/orders/order-handover.test.ts` (S7, S7b) drives the backdating
 * window through `POST /admin/orders/{id}/handover`, including zero meaning off;
 * `test/integration/order-desk-free-line-bounds.test.ts` drives both money
 * bounds through the desk, refused at the shop's figure and accepted below it.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const settings = await import("../../src/services/commerce/commerce-settings.js");

/**
 * The seven, each with the reader that takes it and the figure it answers with.
 *
 * Derived over rather than written out seven times: the point of the issue is
 * that these are ONE defect with seven instances, and a per-key copy of the same
 * scenario is how six of them come to be checked and the seventh not.
 */
const UNREACHABLE = [
  {
    key: "order_draft_ttl_hours",
    panel: "order_desk",
    type: "duration_hours",
    codeDefault: settings.DEFAULT_DRAFT_ORDER_TTL_HOURS,
    written: 12,
    read: async () => (await settings.getOrderDeskConfig("product")).draftTtlHours,
  },
  {
    key: "order_free_line_max_unit_cents",
    panel: "order_desk",
    type: "money",
    codeDefault: settings.DEFAULT_FREE_LINE_MAX_UNIT_CENTS,
    written: 25_000,
    read: async () => (await settings.getFreeLineBounds("product")).maxUnitCents,
  },
  {
    key: "order_free_line_max_total_cents",
    panel: "order_desk",
    type: "money",
    codeDefault: settings.DEFAULT_FREE_LINE_MAX_TOTAL_CENTS,
    written: 75_000,
    read: async () => (await settings.getFreeLineBounds("product")).maxTotalCents,
  },
  {
    key: "order_backdate_max_days",
    panel: "order_desk",
    type: "number",
    codeDefault: settings.DEFAULT_ORDER_BACKDATE_MAX_DAYS,
    written: 90,
    read: () => settings.getOrderBackdateMaxDays("product"),
  },
  {
    key: "reserve_max_extension_hours",
    panel: "reservation",
    type: "duration_hours",
    codeDefault: settings.DEFAULT_HOLD_MAX_EXTENSION_HOURS,
    written: 24,
    read: async () => (await settings.getHoldExtensionBounds("product")).maxExtensionHours,
  },
  {
    key: "reserve_max_lifetime_hours",
    panel: "reservation",
    type: "duration_hours",
    codeDefault: settings.DEFAULT_HOLD_MAX_LIFETIME_HOURS,
    written: 120,
    read: async () => (await settings.getHoldExtensionBounds("product")).maxLifetimeHours,
  },
  {
    key: "reserve_expiry_notice_hours",
    panel: "reservation",
    type: "duration_hours",
    codeDefault: settings.DEFAULT_HOLD_EXPIRY_NOTICE_HOURS,
    written: 2,
    read: () => settings.getHoldExpiryNoticeHours("product"),
  },
] as const;

describe("the seven bounds a shop could not set (#1059)", () => {
  let app: FastifyInstance;
  let cookie: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());

  beforeEach(async () => {
    await resetDatabase();
    fakeRedis.store.clear();
    vi.clearAllMocks();
    await bustSaleRules();
    const admin = await prisma.user.create({ data: { email: "root@x.com", role: "ADMIN" } });
    await giveSystemRole(admin.id, "super_admin");
    cookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION", isRoutable: true },
    });
  });

  const form = () =>
    app.inject({
      method: "GET",
      url: "/admin/content-types/product/sale-rules",
      headers: { cookie },
    });

  const write = (values: Record<string, unknown>) =>
    app.inject({
      method: "PUT",
      url: "/admin/content-types/product/sale-rules",
      headers: { cookie },
      payload: { enabled: true, values },
    });

  it("the corpus is the seven, and nothing has quietly left it", () => {
    // Without this the loops below could iterate an empty list and pass — the
    // failure mode a derived population is most prone to.
    expect(UNREACHABLE).toHaveLength(7);
    expect(new Set(UNREACHABLE.map((f) => f.key)).size).toBe(7);
  });

  it("🔴 each one is a field on a panel, with its type and its bounds", () => {
    // AC1's first half, and the half the defect was: not "a value is wrong" but
    // "there is nowhere to write one". A descriptor with a type and a range is
    // what a panel has to offer before an operator can type anything at all.
    return form().then((res) => {
      expect(res.statusCode, res.body).toBe(200);
      const panels = res.json().panels as {
        key: string;
        fields: { key: string; type: string; min?: number; max?: number }[];
      }[];
      for (const wanted of UNREACHABLE) {
        const panel = panels.find((p) => p.key === wanted.panel);
        expect(panel, `${wanted.key} expects the ${wanted.panel} panel`).toBeDefined();
        const field = panel!.fields.find((f) => f.key === wanted.key);
        expect(field, `${wanted.key} is on no panel — this is the defect itself`).toBeDefined();
        expect(field!.type, `${wanted.key} carries the wrong type`).toBe(wanted.type);
        expect(field!.min, `${wanted.key} declares no lower bound`).toBeTypeOf("number");
        expect(field!.max, `${wanted.key} declares no upper bound`).toBeTypeOf("number");
      }
    });
  });

  it("🔴 the panel default is the reader's own code default, to the number", async () => {
    // A panel default WINS over a reader's fallback, so putting a key on a panel
    // with a different figure would have changed behaviour on every existing
    // instance as a side effect of making the field settable. This is the check
    // that the repair was additive.
    for (const { key, codeDefault, read } of UNREACHABLE) {
      expect(await read(), `${key}'s panel default moved the answer`).toBe(codeDefault);
    }
  });

  it("🔴 a write through the admin door moves the reader's answer", async () => {
    // AC1's second half — the claim the defect falsified. Every key at once, so
    // a repair that reached six of seven is red here rather than plausible.
    const res = await write(Object.fromEntries(UNREACHABLE.map((f) => [f.key, f.written])));
    expect(res.statusCode, res.body).toBe(200);
    await bustSaleRules();

    for (const { key, written, codeDefault, read } of UNREACHABLE) {
      expect(written, `${key}'s fixture value equals its default and proves nothing`).not.toBe(
        codeDefault,
      );
      expect(await read(), `${key} still answers its code default — the write did not arrive`).toBe(
        written,
      );
    }
  });

  it("🔴 the value survives a re-read of the form, and says where it came from", async () => {
    // A write that the READER sees and the FORM does not is an operator typing
    // into a field that always looks empty.
    await write({ order_backdate_max_days: 90, reserve_max_lifetime_hours: 120 });
    const body = (await form()).json();
    expect(body.values.order_backdate_max_days).toBe(90);
    expect(body.source.order_backdate_max_days).toBe("type");
    expect(body.values.reserve_max_lifetime_hours).toBe(120);
    expect(body.source.reserve_max_lifetime_hours).toBe("type");
  });

  it("🔴 zero is a VALUE where the reader says it is, and out of range where it is not", async () => {
    // AC4. `order_backdate_max_days` and `reserve_expiry_notice_hours` accept
    // `>= 0` because zero is how each is turned OFF; the money bounds and the
    // draft window floor at a positive number, so zero there would silently mean
    // "the default" and the field declines it instead of lying.
    const off = await write({ order_backdate_max_days: 0, reserve_expiry_notice_hours: 0 });
    expect(off.statusCode, off.body).toBe(200);
    await bustSaleRules();
    expect(await settings.getOrderBackdateMaxDays("product")).toBe(0);
    expect(await settings.getHoldExpiryNoticeHours("product")).toBe(0);

    const refused = await write({ order_free_line_max_unit_cents: 0 });
    expect(refused.statusCode, refused.body).toBe(422);
  });

  it("a figure outside the field's range is refused, not silently floored", async () => {
    // The bounds on the descriptor are a promise the write path has to keep;
    // otherwise they are a hint the form shows and the server ignores.
    const res = await write({ order_backdate_max_days: 4000 });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.details.fields.order_backdate_max_days).toBeTruthy();
    await bustSaleRules();
    expect(await settings.getOrderBackdateMaxDays("product")).toBe(
      settings.DEFAULT_ORDER_BACKDATE_MAX_DAYS,
    );
  });
});
