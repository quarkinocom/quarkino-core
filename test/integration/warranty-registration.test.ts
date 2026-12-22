import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { registerWarranty } = await import("../../src/services/inventory/warranty.service.js");
const { resetDegradableCountersForTests } =
  await import("../../src/services/security/degradable-counter.js");

/**
 * A warranty registration that is not a serial oracle (M67 T67.6, D67.5, #252).
 *
 * ## What is actually under test
 *
 * Not the registration — that part is easy. **The refusals**, and specifically
 * that they are all the same refusal. `InventoryItem.serial` is unique per
 * organisation because a global one *"would turn the 409 into a side channel
 * telling one tenant that another holds a serial (the #533 lesson)"*, and a
 * public registration endpoint is that side channel opened on the front door.
 * A valid serial is what a counterfeiter needs to make a fake look real, and an
 * enumerable serial space hands them a list.
 */

const uid = () => Math.random().toString(36).slice(2, 10);
let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  resetDegradableCountersForTests();
});

async function soldPiece(opts: {
  serial: string;
  email?: string;
  paidAt?: Date;
  organizationId?: string;
}) {
  const organizationId = opts.organizationId ?? ROOT_ORGANIZATION_ID;
  const unit = await prisma.productUnit.create({
    data: {
      organizationId,
      translationGroupId: `grp-${uid()}`,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
    },
  });
  const item = await prisma.inventoryItem.create({
    data: {
      productUnitId: unit.id,
      organizationId,
      serial: opts.serial,
      // 🔒 Provenance that must never reach a customer.
      acquiredAt: new Date("2025-06-01"),
      acquisitionCostMinor: 12_345,
      condition: "unworn, light wear to the box",
    },
  });
  const order = await prisma.order.create({
    data: {
      organizationId,
      orderNumber: `O-${uid()}`,
      // The address the order was placed with, which a registration must repeat (F-072).
      email: opts.email ?? "buyer@example.com",
      stateKey: "processing",
      currency: "EUR",
      paidAt: opts.paidAt ?? new Date("2026-02-01T00:00:00Z"),
      subtotalCents: 1_000,
      totalCents: 1_000,
      netCents: 1_000,
      vatCents: 0,
      lines: {
        create: [
          {
            title: "A piece",
            quantity: 1,
            unitPriceCents: 1_000,
            netCents: 1_000,
            inventoryItemId: item.id,
          },
        ],
      },
    },
  });
  return { item, order, unit };
}

/**
 * One caller per request unless a test says otherwise.
 *
 * The route carries its own per-ADDRESS limit (10 per 10 minutes), which is the
 * outer bound and not what most of these tests are about — sharing one address
 * across the file would exhaust it and turn every later case into a 429 that
 * looks like a refusal. The per-serial-PREFIX budget, which IS the control
 * under test, is deliberately not addressed away: it is keyed by the serial, so
 * it applies however many addresses an attacker has.
 */
const register = (body: Record<string, unknown>, remoteAddress?: string) =>
  app.inject({
    method: "POST",
    url: "/inventory/warranty/register",
    payload: body,
    remoteAddress:
      remoteAddress ?? `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
  });

describe("warranty registration (T67.6)", () => {
  it("registers with the serial AND the order it was sold on (AC 1)", async () => {
    const { order } = await soldPiece({ serial: "WR-0001" });
    const response = await register({
      serial: "WR-0001",
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.serial).toBe("WR-0001");
    expect(body.months).toBe(12);
  });

  it("🔴 refuses a serial alone (AC 2)", async () => {
    const { order } = await soldPiece({ serial: "WR-0002" });
    expect(order).toBeTruthy();
    // No order reference at all: the schema refuses it, because that field IS
    // the security decision. A rate limit on a bare serial field would slow
    // enumeration rather than prevent it.
    const response = await register({ serial: "WR-0002", email: "buyer@example.com" });
    expect(response.statusCode).toBe(400);
  });

  it("🔴 answers IDENTICALLY for an unknown serial and one on another order (AC 3)", async () => {
    const mine = await soldPiece({ serial: "WR-0003" });
    const someoneElse = await soldPiece({ serial: "WR-0004" });

    const unknown = await register({
      serial: "NO-SUCH-SERIAL",
      orderReference: mine.order.orderNumber,
      email: "buyer@example.com",
    });
    const notYours = await register({
      serial: someoneElse.item.serial,
      orderReference: mine.order.orderNumber,
      email: "buyer@example.com",
    });

    // Byte-identical, status and body. The distinction between "does not exist"
    // and "exists but is not yours" is precisely the one worth having.
    expect(unknown.statusCode).toBe(notYours.statusCode);
    expect(unknown.body).toBe(notYours.body);
  });

  it("🔴 and identically again when somebody ELSE already registered it (AC 5)", async () => {
    const { item, order } = await soldPiece({ serial: "WR-0005", email: "first@example.com" });
    const first = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "first@example.com",
    });
    expect(first.statusCode).toBe(201);

    const other = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "second@example.com",
    });
    const unknown = await register({
      serial: "NO-SUCH-SERIAL",
      orderReference: order.orderNumber,
      email: "second@example.com",
    });
    expect(other.statusCode).toBe(unknown.statusCode);
    expect(other.body).toBe(unknown.body);
  });

  it("🔒 refuses an address that is not the order's, identically to an unknown serial (F-072)", async () => {
    const { item, order } = await soldPiece({ serial: "WR-0072", email: "Buyer@Example.com" });
    const stranger = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "stranger@example.com",
    });
    const unknown = await register({
      serial: "NO-SUCH-SERIAL",
      orderReference: order.orderNumber,
      email: "stranger@example.com",
    });
    expect(stranger.statusCode).toBe(unknown.statusCode);
    expect(stranger.body).toBe(unknown.body);
    expect(await prisma.warrantyRegistration.count(), "nothing registered").toBe(0);

    // The buyer's own address, in any case, still works.
    const buyer = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "BUYER@example.com",
    });
    expect(buyer.statusCode).toBe(201);
  });

  it("is idempotent for the SAME buyer — a resubmitted form is not an attack (AC 5)", async () => {
    const { item, order } = await soldPiece({ serial: "WR-0006" });
    const body = {
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "Buyer@Example.com",
    };
    const first = await register(body);
    const again = await register(body);
    expect(first.statusCode).toBe(201);
    expect(again.statusCode).toBe(201);
    expect(again.json().coverEndsAt).toBe(first.json().coverEndsAt);
    expect(await prisma.warrantyRegistration.count()).toBe(1);
  });

  it("🔴 starts cover at the ORDER's payment date, not at registration (AC 6)", async () => {
    const { item, order } = await soldPiece({
      serial: "WR-0007",
      paidAt: new Date("2026-02-01T00:00:00Z"),
    });
    const response = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    // Registering late must not extend cover, or the period is set by whenever
    // somebody got round to the form and two buyers of one batch get different
    // cover for no reason.
    expect(response.json().coverStartsAt).toBe("2026-02-01T00:00:00.000Z");
    expect(response.json().coverEndsAt).toBe("2027-02-01T00:00:00.000Z");
  });

  it("🔒 tells the customer nothing about provenance (AC 7)", async () => {
    const { item, order } = await soldPiece({ serial: "WR-0008" });
    const response = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    const body = response.body;
    // Cost above all: it is the shop's buying price, and the single most
    // valuable field on the row to anybody outside the shop.
    expect(body).not.toContain("12345");
    expect(body).not.toContain("acquisitionCost");
    expect(body).not.toContain("unworn");
    expect(Object.keys(response.json()).sort()).toEqual([
      "coverEndsAt",
      "coverStartsAt",
      "months",
      "serial",
    ]);
  });

  it("🔒 the SAME serial in two organisations resolves to each one's own piece (AC 8)", async () => {
    // The per-organisation uniqueness is deliberate — a global one *"would turn
    // the 409 into a side channel telling one tenant that another holds a
    // serial"* — and a lookup that crossed organisations would undo it from the
    // other side.
    //
    // 🔴 Two shops legitimately using the same numbering is the case that
    // separates the organisation guard from the order guard. A test where the
    // other tenant's piece is simply not on this order proves nothing: the
    // order check refuses it either way, which is how a sabotage of this filter
    // PASSED before this test was written this way.
    const other = await prisma.organization.create({
      data: { key: `tenant-${uid()}`, name: "Other" },
    });
    const theirs = await soldPiece({
      serial: "SHARED-SERIAL",
      organizationId: other.id,
      email: "their-buyer@example.com",
    });
    const mine = await soldPiece({ serial: "SHARED-SERIAL", email: "my-buyer@example.com" });

    const forThem = await registerWarranty({
      organizationId: other.id,
      serial: "SHARED-SERIAL",
      orderReference: theirs.order.orderNumber,
      email: "their-buyer@example.com",
    });
    const forMe = await registerWarranty({
      organizationId: ROOT_ORGANIZATION_ID,
      serial: "SHARED-SERIAL",
      orderReference: mine.order.orderNumber,
      email: "my-buyer@example.com",
    });
    expect(forThem.serial).toBe("SHARED-SERIAL");
    expect(forMe.serial).toBe("SHARED-SERIAL");

    // Each registration is bound to ITS OWN organisation's piece. Without the
    // organisation filter both lookups return whichever row comes first, so one
    // of these two is the wrong item — or the second call collides on the
    // one-registration-per-piece unique.
    const registrations = await prisma.warrantyRegistration.findMany({
      select: { inventoryItemId: true, organizationId: true },
    });
    expect(registrations).toHaveLength(2);
    expect(registrations.map((r) => r.inventoryItemId).sort()).toEqual(
      [theirs.item.id, mine.item.id].sort(),
    );
  });

  it("takes the warranty period from a SETTING, not from a constant (AC 9)", async () => {
    await prisma.setting.upsert({
      where: { key: "warranty_months" },
      update: { value: 24 },
      create: {
        key: "warranty_months",
        group: "commerce_warranty",
        label: "Warranty length in months",
        type: "NUMBER",
        value: 24,
      },
    });
    const { item, order } = await soldPiece({
      serial: "WR-0010",
      paidAt: new Date("2026-02-01T00:00:00Z"),
    });
    const response = await register({
      serial: item.serial,
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    expect(response.json().months).toBe(24);
    expect(response.json().coverEndsAt).toBe("2028-02-01T00:00:00.000Z");
  });

  it("🔒 budgets attempts per serial PREFIX, because the attack is breadth (AC 4)", async () => {
    // One guess each at many serials sharing a batch prefix is the enumeration
    // this exists to stop — and a per-serial counter would never reach its
    // limit while it ran to completion, because no single serial is guessed
    // twice. Every request here comes from a DIFFERENT address on purpose: an
    // address-keyed limit is not the control under test, and an attacker with a
    // pool of addresses would walk straight past one.
    const { order } = await soldPiece({ serial: "WR-0011" });
    const refusalOf = (response: {
      json: () => { error?: { details?: { fields?: Record<string, string> } } };
    }) => response.json().error?.details?.fields?.serial ?? "";

    const refusals: string[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const response = await register({
        serial: `WR-${String(attempt).padStart(4, "0")}Z`,
        orderReference: order.orderNumber,
        email: "attacker@example.com",
      });
      refusals.push(refusalOf(response));
    }

    // The first guesses get the ordinary refusal: the endpoint is working, and
    // the budget is not simply refusing everything.
    expect(refusals[0]).toContain("could not verify");
    // And the enumeration is cut off before it finishes.
    const rateLimited = refusals.filter((message) => message.includes("Too many"));
    expect(rateLimited.length).toBeGreaterThan(0);
    expect(refusals.filter((m) => m.includes("could not verify")).length).toBeLessThan(25);
  });

  it("🔒 the prefix budget follows the SERIAL, not the caller", async () => {
    // The half that makes the previous test mean something. If the budget were
    // keyed by address, twenty-five requests from twenty-five addresses would
    // all be allowed — which is exactly the attack, and exactly what a
    // per-caller limit cannot see.
    const { order } = await soldPiece({ serial: "WR-0012" });
    const results: string[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const response = await register(
        {
          serial: `WR-${String(attempt).padStart(4, "0")}Q`,
          orderReference: order.orderNumber,
          email: "attacker@example.com",
        },
        // A fresh address every time. Nothing about the caller repeats.
        `192.0.2.${attempt + 1}`,
      );
      results.push(response.json().error?.details?.fields?.serial ?? "");
    }
    expect(results.filter((m) => m.includes("Too many")).length).toBeGreaterThan(0);
  });

  it("🔴 F-471: a double submit of one registration answers the first's cover, not a 500", async () => {
    const { item, order } = await soldPiece({ serial: "WR-RACE-1" });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The first submission has written its row and not yet committed.
    const first = prisma.$transaction(async (tx) => {
      await tx.warrantyRegistration.create({
        data: {
          organizationId: ROOT_ORGANIZATION_ID,
          inventoryItemId: item.id,
          orderId: order.id,
          email: "buyer@example.com",
          startsAt: new Date("2026-02-01T00:00:00Z"),
          endsAt: new Date("2028-02-01T00:00:00Z"),
          months: 24,
        },
      });
      await held;
    });
    await new Promise((r) => setTimeout(r, 200));
    const second = registerWarranty({
      organizationId: ROOT_ORGANIZATION_ID,
      serial: "WR-RACE-1",
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    }).then(
      (value) => value,
      (error: Error) => error,
    );
    await new Promise((r) => setTimeout(r, 300));
    release();
    await first;
    const answer = await second;
    expect(answer, "the second submission must be answered").not.toBeInstanceOf(Error);
    expect(answer).toMatchObject({ serial: "WR-RACE-1", months: 24 });
    expect(await prisma.warrantyRegistration.count({ where: { inventoryItemId: item.id } })).toBe(
      1,
    );
  });
});
