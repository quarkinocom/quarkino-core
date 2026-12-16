import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  transactionalEmailQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../helpers/db.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../src/services/commerce/sale-rules/resolve.js");
const { reserveProduct } = await import("../../src/repositories/cart/reservation.repository.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");

/**
 * M39 T39.1d — the operator's lookup surface.
 *
 * Two things are being tested at once and only one of them is a feature. The
 * feature is that an operator can find a piece and a customer. The control is
 * that the customer half is bounded, thin and logged — a customer search behind
 * a broad capability is the quiet way a customer database walks out.
 */
describe("order desk lookups (M39 T39.1d)", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await resetDatabase();
    await seedOrderWorkflowForTest();
    vi.clearAllMocks();
    await bustCurrencyCache();
    await bustSaleRules();
    await prisma.currency.create({
      data: { code: "EUR", name: "Euro", symbol: "€", minorUnit: 2, isDefault: true },
    });
    await prisma.contentType.create({
      data: {
        key: "product",
        name: "Product",
        kind: "COLLECTION",
        config: { sale: { enabled: true, values: { tax_behavior: "INCLUSIVE" } } },
      },
    });
    await bustCurrencyCache();
    await bustSaleRules();
    const admin = await prisma.user.create({ data: { email: "desk@x.com", role: "ADMIN" } });
    adminId = admin.id;
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;
  });

  const H = () => ({ cookie: adminCookie });
  let nextSlug = 0;

  async function makePiece(
    reference: string,
    opts: { status?: "PUBLISHED" | "DRAFT"; availability?: string } = {},
  ): Promise<string> {
    const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
    const slug = `piece-${(nextSlug += 1)}`;
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: `Bag ${reference}`,
        slug,
        status: opts.status ?? "PUBLISHED",
        data: {
          price_cents: 120000,
          availability: opts.availability ?? "in_stock",
          reference,
        },
      },
    });
    return entry.id;
  }

  it("AC1 — finds a piece by reference, with its availability and its hold", async () => {
    const free = await makePiece("REF-AAA");
    const held = await makePiece("REF-AAB");
    await reserveProduct(held, null, new Date(Date.now() + 3_600_000));

    const res = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/pieces?q=REF-AA",
      headers: H(),
    });
    expect([res.statusCode, res.body]).toEqual([200, res.body]);
    const pieces: Record<string, unknown>[] = res.json().pieces;
    expect(pieces).toHaveLength(2);

    const freeHit = pieces.find((p) => p.productEntryId === free)!;
    expect(freeHit).toMatchObject({
      reference: "REF-AAA",
      unitPriceCents: 120000,
      availability: "in_stock",
      sellable: true,
      heldUntil: null,
      heldBy: null,
    });

    const heldHit = pieces.find((p) => p.productEntryId === held)!;
    expect(heldHit.availability).toBe("reserved");
    expect(heldHit.heldBy).toBe("cart");
    expect(typeof heldHit.heldUntil).toBe("string");
    // A held piece is still sellable at the desk — converting somebody's hold
    // into an order is the whole point of T39.4c.
    expect(heldHit.sellable).toBe(true);
  });

  it("AC2 — a sold piece is marked unsellable, never silently addable", async () => {
    const sold = await makePiece("REF-GONE", { availability: "sold" });
    const res = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/pieces?q=REF-GONE",
      headers: H(),
    });
    const hit = res
      .json()
      .pieces.find((p: { productEntryId: string }) => p.productEntryId === sold);
    expect(hit.availability).toBe("sold");
    expect(hit.sellable).toBe(false);
  });

  it("AC3 — a customer search returns the declared fields and nothing else", async () => {
    const customer = await prisma.user.create({
      data: {
        email: "giulia@example.com",
        firstName: "Giulia",
        lastName: "Rossi",
        phone: "+390000001",
        // Fields that must NOT come back, however the schema evolves.
        locale: "it",
        status: "ACTIVE",
      },
    });

    const res = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/customers?q=giulia",
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    const [hit] = res.json().customers;
    expect(Object.keys(hit).sort()).toEqual([
      "email",
      "firstName",
      "lastName",
      "lastOrderAt",
      "orderCount",
      "phone",
      "userId",
    ]);
    expect(hit.userId).toBe(customer.id);
    expect(hit.orderCount).toBe(0);
  });

  it("AC4 — a one-character query is refused rather than returning the table", async () => {
    await makePiece("REF-XYZ");
    for (const url of [
      "/admin/orders/drafts/lookup/pieces?q=R",
      "/admin/orders/drafts/lookup/customers?q=a",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: H() });
      expect([url, res.statusCode]).toEqual([url, 422]);
    }
  });

  it("AC5 — an operator without the desk capability gets 403 on all three", async () => {
    const clerk = await prisma.user.create({ data: { email: "clerk@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "clerk", name: "Clerk", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "orders:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    const cookie = { cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}` };

    for (const url of [
      "/admin/orders/drafts/lookup/pieces?q=REF",
      "/admin/orders/drafts/lookup/customers?q=abc",
      "/admin/orders/drafts/lookup/customers/some-id/addresses",
    ]) {
      const res = await app.inject({ method: "GET", url, headers: cookie });
      expect([url, res.statusCode]).toEqual([url, 403]);
    }
  });

  it("AC6 — every customer search is audited with the actor and the query", async () => {
    await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/customers?q=nobody-at-all",
      headers: H(),
    });
    const rows = await prisma.auditLog.findMany({
      where: { action: "order_desk.customer_search" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(adminId);
    expect(rows[0]?.metadata).toMatchObject({ query: "nobody-at-all", hits: 0 });
  });

  it("AC7 — the address list returns only that customer's addresses", async () => {
    const mine = await prisma.user.create({ data: { email: "mine@x.com" } });
    const theirs = await prisma.user.create({ data: { email: "theirs@x.com" } });
    await prisma.address.create({
      data: {
        userId: mine.id,
        address1: "Via Roma 1",
        city: "Rome",
        zip: "00100",
        countryCode: "IT",
        isDefault: true,
      },
    });
    await prisma.address.create({
      data: {
        userId: theirs.id,
        address1: "Somewhere else",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
      },
    });

    const res = await app.inject({
      method: "GET",
      url: `/admin/orders/drafts/lookup/customers/${mine.id}/addresses`,
      headers: H(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().addresses).toHaveLength(1);
    expect(res.json().addresses[0].city).toBe("Rome");

    // An unknown customer and one with no addresses answer identically, so
    // this cannot be used to ask whether an account exists.
    const unknown = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/customers/no-such-user/addresses",
      headers: H(),
    });
    expect(unknown.statusCode).toBe(200);
    expect(unknown.json().addresses).toEqual([]);
  });

  it("AC9 — an unpublished piece needs its own capability to be visible at all", async () => {
    const draftEntry = await makePiece("REF-SECRET", { status: "DRAFT" });

    // A super-admin holds `order_unpublished:manage` and sees it.
    const seen = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/pieces?q=REF-SECRET",
      headers: H(),
    });
    expect(seen.json().pieces.map((p: { productEntryId: string }) => p.productEntryId)).toEqual([
      draftEntry,
    ]);

    // An operator with the desk but not that capability does not see it — and
    // it is ABSENT, not refused: someone who may not sell it has no business
    // knowing it exists.
    const clerk = await prisma.user.create({ data: { email: "clerk2@x.com", role: "ADMIN" } });
    const role = await prisma.role.create({
      data: { key: "desk_only", name: "Desk only", isSystem: false, level: 40 },
    });
    await prisma.roleCapability.create({
      data: { roleId: role.id, capability: "order_desk:manage" },
    });
    await prisma.roleAssignment.create({ data: { userId: clerk.id, roleId: role.id } });
    await invalidateUser(clerk.id);

    const hidden = await app.inject({
      method: "GET",
      url: "/admin/orders/drafts/lookup/pieces?q=REF-SECRET",
      headers: { cookie: `access_token=${app.jwt.sign({ userId: clerk.id })}` },
    });
    expect(hidden.statusCode).toBe(200);
    expect(hidden.json().pieces).toEqual([]);
  });

  it("AC8 — the lookups are rate-limited per operator", async () => {
    await makePiece("REF-LIMIT");
    let limited = 0;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const res = await app.inject({
        method: "GET",
        url: "/admin/orders/drafts/lookup/customers?q=abc",
        headers: H(),
      });
      if (res.statusCode === 429) limited += 1;
    }
    // The customer search allows 30 a minute; the remaining ten are refused.
    expect(limited).toBeGreaterThan(0);
  });
});
