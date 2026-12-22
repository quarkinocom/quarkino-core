import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const fakeRedis = await vi.hoisted(async () =>
  (await import("../../helpers/redis-double.js")).makeRedisDouble(),
);
vi.mock("../../../src/lib/queue/connection.js", () => ({
  createRedisConnection: () => fakeRedis.client,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { asUser } = await import("../../helpers/actors.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { resetDegradableCountersForTests } =
  await import("../../../src/services/security/degradable-counter.js");
const { SERIAL_VERIFICATION_ENABLED_KEY, SERIAL_VERIFICATION_FIELDS_KEY } =
  await import("../../../src/services/inventory/verification.js");

/**
 * Verifying a serial, and registering a warranty against one (M38 T38.2b,
 * M67 T67.6).
 *
 * Both endpoints answer questions about a physical object to anybody who asks,
 * so both are serial ORACLES unless built not to be — and the assertions that
 * matter here are about SAMENESS: that several different failures produce one
 * indistinguishable refusal. A test comparing each refusal to a literal would
 * stay green while all of them drifted together into something informative, so
 * every such scenario compares the refusals to EACH OTHER.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

/**
 * A fresh address per test.
 *
 * Both endpoints carry a bespoke limit (20/minute and 10/10 minutes) that the
 * suite-wide `RATE_LIMIT_MAX` does not loosen — the effective limit is the
 * STRICTER of the two. The limiter store is in memory and lives as long as the
 * app, which `beforeAll` builds once, so without this a scenario added later
 * spends the last of the budget and the 429 lands on a scenario nobody touched.
 */
let testAddress = "";
let addressCounter = 0;

beforeEach(async () => {
  await resetDatabase();
  fakeRedis.store.clear();
  resetDegradableCountersForTests();
  vi.clearAllMocks();
  addressCounter += 1;
  testAddress = `198.51.100.${addressCounter % 250}`;
});

/** A physical piece, sold on a paid order. Built directly: `receiveItem` needs a ledger location. */
async function soldPiece(
  opts: {
    serial: string;
    email?: string;
    paidAt?: Date;
    organizationId?: string;
    userId?: string;
  } = {
    serial: "SN-1",
  },
) {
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
      acquiredAt: new Date("2025-06-01T00:00:00.000Z"),
      acquisitionCostMinor: 12_345,
      condition: "unworn, light wear to the box",
      note: "bought at auction",
    },
  });
  const order = await prisma.order.create({
    data: {
      organizationId,
      orderNumber: `O-${uid()}`,
      // The address the order was placed with, which a registration repeats (F-072).
      email: opts.email ?? "buyer@example.com",
      ...(opts.userId ? { userId: opts.userId } : {}),
      stateKey: "processing",
      currency: "EUR",
      paidAt: opts.paidAt ?? new Date("2026-02-01T00:00:00.000Z"),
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

async function setting(key: string, value: unknown, type = "TEXT") {
  await prisma.setting.upsert({
    where: { key },
    update: { value: value as never },
    create: { key, group: "commerce", label: key, type: type as never, value: value as never },
  });
}

const enableVerification = async (fields: string[]) => {
  await setting(SERIAL_VERIFICATION_ENABLED_KEY, true, "BOOLEAN");
  await setting(SERIAL_VERIFICATION_FIELDS_KEY, fields.join(","));
};

const verify = (serial: string, address = testAddress) =>
  app.inject({
    method: "GET",
    url: `/inventory/verify/${encodeURIComponent(serial)}`,
    remoteAddress: address,
  });

describe("GET /inventory/verify/{serial} — is this piece one of yours", () => {
  it("S1 404 — closed by default, and a real serial is not disclosed by its existence", async () => {
    await soldPiece({ serial: "SN-REAL" });
    const res = await verify("SN-REAL");
    expectError(res, 404, "NOT_FOUND");
  });

  it("S2 200 — switched on with nothing opted into, the serial IS the whole answer", async () => {
    await soldPiece({ serial: "SN-BARE" });
    await enableVerification([]);
    const res = await verify("SN-BARE");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ serial: "SN-BARE" });
  });

  it("S3 200 — each field is opted into separately", async () => {
    await soldPiece({ serial: "SN-FIELDS" });
    await enableVerification(["state", "condition", "acquiredAt"]);
    const res = await verify("SN-FIELDS");
    expect(res.json()).toEqual({
      serial: "SN-FIELDS",
      state: "AVAILABLE",
      condition: "unworn, light wear to the box",
      acquiredAt: "2025-06-01T00:00:00.000Z",
    });
  });

  it("S4 200 — the product title comes from the oldest sister in the group", async () => {
    const { unit } = await soldPiece({ serial: "SN-TITLE" });
    const contentTypeId = (
      await prisma.contentType.create({
        data: { key: `product-${uid()}`, name: "Product", kind: "COLLECTION" },
      })
    ).id;
    await prisma.entry.create({
      data: {
        contentTypeId,
        title: "The Birch",
        slug: `birch-${uid()}`,
        locale: "en",
        status: "PUBLISHED",
        data: {},
        translationGroupId: unit.translationGroupId,
        createdAt: new Date("2020-01-01T00:00:00.000Z"),
      },
    });
    await prisma.entry.create({
      data: {
        contentTypeId,
        title: "Le Birch",
        slug: `birch-fr-${uid()}`,
        locale: "fr",
        status: "PUBLISHED",
        data: {},
        translationGroupId: unit.translationGroupId,
        createdAt: new Date("2024-01-01T00:00:00.000Z"),
      },
    });
    await enableVerification(["productTitle"]);
    expect((await verify("SN-TITLE")).json()).toEqual({
      serial: "SN-TITLE",
      productTitle: "The Birch",
    });
  });

  it("F-633 S4b 200 — a serial whose product is gone is answered without its title, not refused", async () => {
    // The unit's group has no entry at all: the product is gone.
    await soldPiece({ serial: "SN-ORPHAN" });
    await enableVerification(["state", "productTitle"]);
    const res = await verify("SN-ORPHAN");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ serial: "SN-ORPHAN", state: expect.any(String) });
  });

  it("S5 404 🔒 — three different failures give one byte-identical refusal", async () => {
    // The property is SAMENESS, so the three are compared to each other. A test
    // comparing each to a literal would stay green while all three drifted
    // together into something informative.
    await soldPiece({ serial: "SN-OFF" });
    const whileOff = await verify("SN-OFF");

    await enableVerification(["state"]);
    const unknown = await verify("SN-NEVER-EXISTED");
    const otherTenant = await verify("SN-ELSEWHERE");

    for (const res of [whileOff, unknown, otherTenant]) expect(res.statusCode).toBe(404);
    expect(unknown.body).toBe(whileOff.body);
    expect(otherTenant.body).toBe(whileOff.body);
    expect(unknown.body.length).toBe(whileOff.body.length);
    // And the shape is the ordinary envelope, asserted once so the three being
    // equal is not three copies of something bespoke.
    expectError(unknown, 404, "NOT_FOUND");
  });

  it("S6 404 🔒 — a second tenant is not a second oracle", async () => {
    const org = await prisma.organization.create({
      data: { key: `acme-${uid()}`, name: "Acme" },
    });
    await soldPiece({ serial: "SN-ACME", organizationId: org.id });
    await enableVerification(["state"]);
    // The public request carries no acting organisation, and serials are unique
    // PER organisation — so the lookup is scoped to root rather than answering
    // with whichever tenant happened to match.
    expectError(await verify("SN-ACME"), 404, "NOT_FOUND");
  });

  it("S7 200 🔒 — the setting cannot add a field the code does not allow", async () => {
    await soldPiece({ serial: "SN-COST" });
    await enableVerification(["state", "acquisitionCostMinor", "note", "id"]);
    const res = await verify("SN-COST");
    // `disclosedFields()` filters the operator's list against DISCLOSABLE_FIELDS,
    // so an allow-list in the CODE decides. What a shop paid is not a fact about
    // authenticity, and no setting should be one mis-click from publishing a margin.
    expect(res.json()).toEqual({ serial: "SN-COST", state: "AVAILABLE" });
    expect(res.body).not.toContain("12345");
    expect(res.body).not.toContain("auction");
  });

  it("S8 400 — a serial over the declared bound is refused in the envelope (#1035)", async () => {
    await enableVerification(["state"]);
    // 🔴 This asserted 414 with `FST_ERR_MAX_PARAM_LENGTH` and a STRING where
    // the envelope has an object. `serialParamsSchema` declares 128 and
    // Fastify's `maxParamLength` defaulted to 100, so the router refused first —
    // during matching, where `setErrorHandler` cannot reach — and the declared
    // bound was unreachable. That was the one response in the API a client
    // written against the envelope could not parse, which is exactly what the
    // not-found handler exists to prevent for a mistyped URL. #876.
    expectValidationError(await verify("x".repeat(129)));

    // Under the bound, the schema finds nothing and says so the ordinary way —
    // the pair is what makes the line above about the LENGTH and not about the
    // serial being unknown.
    expectError(await verify("x".repeat(99)), 404, "NOT_FOUND");
  });

  it("S9 429 — the twenty-first request from one address inside a minute", async () => {
    await soldPiece({ serial: "SN-BURST" });
    await enableVerification(["state"]);
    const address = "203.0.113.77";
    let refusedAt = -1;
    for (let n = 0; n < 40 && refusedAt < 0; n += 1) {
      if ((await verify("SN-BURST", address)).statusCode === 429) refusedAt = n;
    }
    // Bespoke and tighter than the app default: this is the endpoint somebody
    // would point a list of candidate serials at.
    expect(refusedAt, "20 a minute, so the 21st is the first refusal").toBe(20);
    expectError(await verify("SN-BURST", address), 429, "RATE_LIMITED");
  });

  it("S10 — every answer is privately cacheable, never publicly", async () => {
    await soldPiece({ serial: "SN-CACHE" });
    await enableVerification(["state"]);
    const hit = await verify("SN-CACHE");
    const miss = await verify("SN-GONE");
    for (const res of [hit, miss]) {
      // `public` would let a shared cache serve one visitor's answer to another
      // after an operator switched disclosure off.
      expect(res.headers["cache-control"]).toBe("private, max-age=60");
    }
  });

  it("S11 200 — the body carries nothing beyond the declared fields", async () => {
    await soldPiece({ serial: "SN-CLEAN" });
    await enableVerification(["state", "condition", "acquiredAt"]);
    const res = await verify("SN-CLEAN");
    expect(Object.keys(res.json()).sort()).toEqual(["acquiredAt", "condition", "serial", "state"]);
    for (const trace of ["acquisitionCostMinor", "note", "organizationId", "productUnitId"]) {
      expect(res.body, `the public answer must not carry ${trace}`).not.toContain(trace);
    }
  });
});

describe("the identity hook reaches exactly the two routes that read one (#1039)", () => {
  it("🔴 is registered per-route, not on the whole file", async () => {
    // Structural, because there is nothing to observe: `verify` and
    // `unsubscribe` never read `request.user`, so giving them the hook would
    // change no response — it would only widen what runs on two more public
    // handlers, and nothing downstream would ever say so.
    //
    // The shape that would be wrong is `fastify.addHook("onRequest", ...)` at
    // the top of the file, which is how the cart route does it and is right
    // there; here it would be four routes' worth of session decoding for two
    // routes' worth of use.
    const source = readFileSync(
      join(process.cwd(), "src", "routes", "inventory", "verification.routes.ts"),
      "utf8",
    );
    const occurrences = source.match(/onRequest: fastify\.authenticateOptional/g) ?? [];
    expect(occurrences.length, "one per route that reads an identity, and no more").toBe(2);
    expect(source, "not registered for the whole file").not.toContain(
      'addHook("onRequest", fastify.authenticateOptional)',
    );

    // And they read what the GUARD decided, not what the token said. 🔴
    // `authenticateOptional` sets `request.authUserId`, and it is not
    // `request.user.userId`: it excludes a 2FA challenge token and a
    // deactivated or deleted account, both of which the guard downgrades to a
    // guest. A handler reading the raw payload would link those, and the hook
    // would look like it was working.
    const reads = source.match(/request\.authUserId \?\? null/g) ?? [];
    expect(reads.length, "two reads, two hooks").toBe(2);
    expect(source, "never the raw JWT payload").not.toContain("request.user?.userId");
  });
});

describe("POST /inventory/warranty/register — the order reference is the password", () => {
  const register = (payload: Record<string, unknown>, address = testAddress, cookie?: string) =>
    app.inject({
      method: "POST",
      url: "/inventory/warranty/register",
      payload,
      remoteAddress: address,
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("S1 201 — a piece, the order it was sold on, and an address", async () => {
    const { order } = await soldPiece({ serial: "SN-W1" });
    const res = await register({
      serial: "SN-W1",
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    expect(res.statusCode).toBe(201);
    expect(Object.keys(res.json()).sort()).toEqual([
      "coverEndsAt",
      "coverStartsAt",
      "months",
      "serial",
    ]);
    expect(res.json().serial).toBe("SN-W1");
  });

  it("S2 201 — the registration is written against the piece", async () => {
    const { item, order } = await soldPiece({ serial: "SN-W2" });
    await register({
      serial: "SN-W2",
      orderReference: order.orderNumber,
      email: "Buyer@Example.com",
    });
    await expectPersisted("warrantyRegistration", { inventoryItemId: item.id }, {});
  });

  it("S2b 201 🔴 — a signed-in buyer is recorded as themselves, a guest as nobody (#1039)", async () => {
    // 🔴 The handler read `request.user?.userId ?? null` on a route that
    // registered no `authenticateOptional` hook, so the line was dead and every
    // registration was anonymous — while the column and its relation said
    // otherwise, and the code read as though the linkage worked.
    //
    // Both halves, because only the pair proves the hook is doing something: a
    // route that recorded every caller as the same user would pass the first
    // assertion alone.
    const buyer = await asUser(app);
    const { item, order } = await soldPiece({ serial: "SN-W2B" });
    const res = await register(
      { serial: "SN-W2B", orderReference: order.orderNumber, email: "buyer@example.com" },
      testAddress,
      buyer.cookie,
    );
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    await expectPersisted(
      "warrantyRegistration",
      { inventoryItemId: item.id },
      { userId: buyer.id },
    );

    const guestPiece = await soldPiece({ serial: "SN-W2C", email: "guest@example.com" });
    await register({
      serial: "SN-W2C",
      orderReference: guestPiece.order.orderNumber,
      email: "guest@example.com",
    });
    await expectPersisted(
      "warrantyRegistration",
      { inventoryItemId: guestPiece.item.id },
      { userId: null },
    );
  });

  it("S2c 201 🔴 — a rotten token is a guest, and the account does not rewrite the address (#1039)", async () => {
    // Two decisions in one scenario because they are the same decision: the
    // identity is a BONUS on this route, never a requirement and never an
    // override. A customer whose session expired must still be able to
    // register, and somebody registering a gift keeps the address they typed.
    const expiredPiece = await soldPiece({ serial: "SN-W2D", email: "expired@example.com" });
    const expired = await register(
      {
        serial: "SN-W2D",
        orderReference: expiredPiece.order.orderNumber,
        email: "expired@example.com",
      },
      testAddress,
      "session=not-a-real-token",
    );
    expect(expired.statusCode, expired.body.slice(0, 200)).toBe(201);
    await expectPersisted(
      "warrantyRegistration",
      { inventoryItemId: expiredPiece.item.id },
      { userId: null },
    );

    const buyer = await asUser(app);
    // The buyer's own order: their session is what lets them register it under
    // the recipient's address (F-072).
    const giftPiece = await soldPiece({ serial: "SN-W2E", userId: buyer.id });
    await register(
      {
        serial: "SN-W2E",
        orderReference: giftPiece.order.orderNumber,
        email: "the-recipient@example.com",
      },
      testAddress,
      buyer.cookie,
    );
    await expectPersisted(
      "warrantyRegistration",
      { inventoryItemId: giftPiece.item.id },
      { userId: buyer.id, email: "the-recipient@example.com" },
    );
    expect(buyer.email, "the fixture is only meaningful if the two differ").not.toBe(
      "the-recipient@example.com",
    );
  });

  it("S2d 201 🔴 — a DEACTIVATED account's token registers as a guest (#1039)", async () => {
    // The scenario that separates `request.authUserId` from
    // `request.user.userId`. Both are populated once the hook runs; only the
    // first respects the guard's own decision to downgrade a deactivated or
    // deleted account to a guest. Reading the payload instead would link the
    // registration to a user the system has switched off, and every other
    // scenario here would still be green.
    const buyer = await asUser(app);
    await prisma.user.update({ where: { id: buyer.id }, data: { status: "DISABLED" } });
    const { item, order } = await soldPiece({
      serial: "SN-W2F",
      email: "switched-off@example.com",
    });

    const res = await register(
      { serial: "SN-W2F", orderReference: order.orderNumber, email: "switched-off@example.com" },
      testAddress,
      buyer.cookie,
    );
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
    await expectPersisted("warrantyRegistration", { inventoryItemId: item.id }, { userId: null });
  });

  it("S3 201 — cover runs from the order payment, so registering late does not extend it", async () => {
    const paidAt = new Date("2025-09-01T00:00:00.000Z");
    const { order } = await soldPiece({ serial: "SN-W3", paidAt });
    const res = await register({
      serial: "SN-W3",
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    expect(res.json().coverStartsAt).toBe(paidAt.toISOString());
  });

  it("S4 201 — the same buyer registering twice gets the same window", async () => {
    const { order } = await soldPiece({ serial: "SN-W4" });
    const body = {
      serial: "SN-W4",
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    };
    const first = await register(body);
    const second = await register(body);
    // A resubmitted form is not an attack, and a 409 would send a real customer
    // to support.
    expect([first.statusCode, second.statusCode]).toEqual([201, 201]);
    expect(second.json()).toEqual(first.json());
    expect(await prisma.warrantyRegistration.count()).toBe(1);
  });

  it("S5 422 🔒 — a different buyer is told what an unknown serial is told", async () => {
    const { order } = await soldPiece({ serial: "SN-W5", email: "first@example.com" });
    await register({
      serial: "SN-W5",
      orderReference: order.orderNumber,
      email: "first@example.com",
    });
    const stranger = await register({
      serial: "SN-W5",
      orderReference: order.orderNumber,
      email: "second@example.com",
    });
    const unknown = await register({
      serial: "SN-NOBODY",
      orderReference: order.orderNumber,
      email: "second@example.com",
    });
    expect(stranger.body).toBe(unknown.body);
    expect(await prisma.warrantyRegistration.count()).toBe(1);
  });

  it("S5b 422 🔒 — an address that is not the order's is refused like an unknown serial; the order's own account may name another (F-072)", async () => {
    const { order } = await soldPiece({ serial: "SN-W5B" });
    const stranger = await register({
      serial: "SN-W5B",
      orderReference: order.orderNumber,
      email: "stranger@example.com",
    });
    const unknown = await register({
      serial: "SN-NOBODY",
      orderReference: order.orderNumber,
      email: "stranger@example.com",
    });
    expect(stranger.statusCode).toBe(422);
    expect(stranger.body).toBe(unknown.body);

    // A signed-in account that did NOT place the order is a stranger too.
    const other = await asUser(app);
    const signedInStranger = await register(
      { serial: "SN-W5B", orderReference: order.orderNumber, email: "stranger@example.com" },
      testAddress,
      other.cookie,
    );
    expect(signedInStranger.body).toBe(unknown.body);
    expect(await prisma.warrantyRegistration.count()).toBe(0);
  });

  it("S6 422 🔒 — four different failures give one byte-identical refusal", async () => {
    const mine = await soldPiece({ serial: "SN-W6" });
    const other = await soldPiece({ serial: "SN-W6-OTHER" });
    const unpaid = await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: `O-UNPAID-${uid()}`,
        email: "x@example.com",
        stateKey: "processing",
        currency: "EUR",
        subtotalCents: 1,
        totalCents: 1,
        netCents: 1,
        vatCents: 0,
      },
    });

    const refusals = [
      // a serial nobody has
      await register({
        serial: "SN-NEVER",
        orderReference: mine.order.orderNumber,
        email: "b@example.com",
      }),
      // a real serial against an order that was never paid
      await register({
        serial: "SN-W6",
        orderReference: unpaid.orderNumber,
        email: "b@example.com",
      }),
      // a real serial against a real paid order it was NOT sold on
      await register({
        serial: "SN-W6",
        orderReference: other.order.orderNumber,
        email: "b@example.com",
      }),
      // an order reference nobody has
      await register({
        serial: "SN-W6",
        orderReference: "O-NEVER",
        email: "b@example.com",
      }),
    ];
    for (const res of refusals) expect(res.statusCode).toBe(422);
    for (const res of refusals) expect(res.body).toBe(refusals[0]!.body);
    expectError(refusals[0]!, 422, "VALIDATION_FAILED");
    expect(await prisma.warrantyRegistration.count()).toBe(0);
  });

  it("S7 422 — a cancelled order is refused the same way an unpaid one is", async () => {
    const { order } = await soldPiece({ serial: "SN-W7" });
    await prisma.order.update({
      where: { id: order.id },
      data: { cancelledAt: new Date() },
    });
    const res = await register({
      serial: "SN-W7",
      orderReference: order.orderNumber,
      email: "b@example.com",
    });
    expectError(res, 422, "VALIDATION_FAILED");
  });

  it("S8 400 — the shape is refused before any of that", async () => {
    expectValidationError(await register({}), "serial");
    expectValidationError(
      await register({ serial: "S", orderReference: "O", email: "not-an-address" }),
      "email",
    );
    expectValidationError(
      await register({ serial: "S", orderReference: "O", email: "a@b.co", nope: 1 }),
      "nope",
    );
    expectValidationError(
      await register({ serial: "x".repeat(121), orderReference: "O", email: "a@b.co" }),
      "serial",
    );
  });

  it("S9 422 — a whitespace-only serial is trimmed, and a space is not a serial", async () => {
    const { order } = await soldPiece({ serial: "SN-W9" });
    const res = await register({
      serial: "   ",
      orderReference: order.orderNumber,
      email: "b@example.com",
    });
    expectError(res, 422, "VALIDATION_FAILED");
  });

  it("S10 422 🔒 — the prefix budget refuses a serial that WOULD have worked", async () => {
    // The limiter's refusal and a wrong serial are deliberately the same error,
    // so a test that only read the status could not tell which fired. What
    // separates them is that the budget is consulted BEFORE the lookup — so the
    // assertion is made against a registration that would otherwise succeed.
    const { order } = await soldPiece({ serial: "SN-BUDGET" });
    // Each attempt from a DIFFERENT address, which is the case the prefix budget
    // exists for: the attack is breadth across a numbering space, and the
    // route's own 10-per-10-minutes limit only slows an attacker who has one
    // address. Driving this from one address would hit that limit at ten and
    // never reach the budget under test.
    for (let n = 0; n < 20; n += 1) {
      await register(
        { serial: `SN-B${n}`, orderReference: "O-NEVER", email: "b@example.com" },
        `192.0.2.${n + 1}`,
      );
    }
    const valid = await register(
      { serial: "SN-BUDGET", orderReference: order.orderNumber, email: "b@example.com" },
      "192.0.2.200",
    );
    // The serial, the order and the address are all fine. It is refused anyway,
    // and refused with the SAME error a wrong serial gets — which is why this
    // has to be asserted against a registration that would otherwise succeed.
    expect(valid.statusCode, "the budget is per serial PREFIX, and SN-B is the prefix").toBe(422);
    expect(await prisma.warrantyRegistration.count()).toBe(0);
  });

  it("S11 201 — the answer carries the cover and nothing about the piece", async () => {
    const { order } = await soldPiece({ serial: "SN-W11" });
    const res = await register({
      serial: "SN-W11",
      orderReference: order.orderNumber,
      email: "buyer@example.com",
    });
    for (const trace of ["12345", "auction", "unworn", order.id, order.email]) {
      expect(res.body, `the customer answer must not carry ${trace}`).not.toContain(trace);
    }
  });
});
