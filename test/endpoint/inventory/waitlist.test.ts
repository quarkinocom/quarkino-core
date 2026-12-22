import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { ensureImplicitUnit } =
  await import("../../../src/repositories/catalog/product-unit.repository.js");

/**
 * Asking to be told when something is back, and stopping (M38 T38.6a).
 *
 * Both endpoints are deliberately uninformative, and for the same reason:
 * anybody may ask about anybody's address, and anybody may present any token.
 * So the join answers 202 rather than 201 — whether a row was created is exactly
 * what it must not say — and the unsubscribe answers 200 for a token that never
 * existed, because a 404 would be a way to test tokens.
 *
 * Both properties are about SAMENESS, and sameness cannot be asserted from the
 * response alone: three identical bodies are also what three identical failures
 * look like. Every such scenario here reads the database as its second half.
 */

const uid = () => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

/** A fresh address per test: the join carries a bespoke 10/minute that the suite ceiling does not loosen. */
let testAddress = "";
let addressCounter = 0;

beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  addressCounter += 1;
  testAddress = `198.51.100.${addressCounter % 250}`;
});

/** A unit of a published product: the only kind a join may name (#1278). */
async function unit() {
  const translationGroupId = `grp-${uid()}`;
  const type =
    (await prisma.contentType.findUnique({ where: { key: "product" } })) ??
    (await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION" },
    }));
  await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: "Scarf",
      slug: `scarf-${uid()}`,
      locale: "en",
      status: "PUBLISHED",
      translationGroupId,
      data: {},
    },
  });
  return prisma.productUnit.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      translationGroupId,
      unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
        .id,
    },
  });
}

const join = (
  payload: Record<string, unknown>,
  opts: { address?: string; cookie?: string; locale?: string } = {},
) =>
  app.inject({
    method: "POST",
    url: "/inventory/waitlist",
    payload,
    remoteAddress: opts.address ?? testAddress,
    headers: {
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.locale ? { "accept-language": opts.locale } : {}),
    },
  });

const unsubscribe = (token: string, address = testAddress) =>
  app.inject({
    method: "POST",
    url: `/inventory/waitlist/unsubscribe/${encodeURIComponent(token)}`,
    remoteAddress: address,
  });

describe("POST /inventory/waitlist — tell me when it is back", () => {
  it("S1 202 — a row with the address lower-cased and an unsubscribe token", async () => {
    const productUnit = await unit();
    const res = await join({
      productUnitId: productUnit.id,
      email: "Waiter@Example.com",
      consent: true,
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });
    const row = await expectPersisted<{ unsubscribeToken: string }>(
      "stockWaitlistEntry",
      { productUnitId: productUnit.id },
      { email: "waiter@example.com", unsubscribedAt: null, userId: null },
    );
    expect(row.unsubscribeToken.length).toBeGreaterThan(20);
  });

  it("S2 202 🔴 — a signed-in caller is recorded as themselves, a guest as nobody (#1039)", async () => {
    // 🔴 REWRITTEN. This asserted `userId: null` for a signed-in caller — the
    // defect, recorded so it was reproducible from the repository — and a
    // scenario that pins the absence of a fix goes green by the fix not
    // existing. The handler read `request.user?.userId ?? null` on a route that
    // registered no `authenticateOptional` hook, so the line was dead and every
    // entry was anonymous while the column and its relation said otherwise.
    //
    // Both halves, because only the pair proves the hook is doing something: a
    // route that recorded EVERY caller as the same user would pass the first
    // assertion alone.
    const productUnit = await unit();
    const customer = await asUser(app);
    await join(
      { productUnitId: productUnit.id, email: "member@example.com", consent: true },
      { cookie: customer.cookie },
    );
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: productUnit.id, email: "member@example.com" },
      { userId: customer.id },
    );

    const guestUnit = await unit();
    await join({ productUnitId: guestUnit.id, email: "guest@example.com", consent: true });
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: guestUnit.id, email: "guest@example.com" },
      { userId: null },
    );
  });

  it("S2b 202 🔴 — a rotten token is a GUEST here, not a 401 (#1039)", async () => {
    // The regression this change could have introduced. `authenticateOptional`
    // means the identity is a bonus, not a requirement — a customer whose
    // session expired between opening the page and clicking the button must
    // still be able to join, as nobody.
    const productUnit = await unit();
    const res = await join(
      { productUnitId: productUnit.id, email: "expired@example.com", consent: true },
      { cookie: "session=not-a-real-token" },
    );
    expect(res.statusCode, res.body.slice(0, 200)).toBe(202);
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: productUnit.id, email: "expired@example.com" },
      { userId: null },
    );
  });

  it("S2d 202 🔴 — a DEACTIVATED account's token joins as a guest (#1039)", async () => {
    // 🔴 The scenario that separates `request.authUserId` from
    // `request.user.userId`. Both are populated once the hook runs; only the
    // first respects `authenticateOptional`'s own decision to downgrade a
    // deactivated or deleted account to a guest. Without it, the sabotage that
    // reads the raw JWT payload here reddens only the structural test — which
    // is how a repair passes its exam and links a user the system switched off.
    const productUnit = await unit();
    const customer = await asUser(app);
    await prisma.user.update({ where: { id: customer.id }, data: { status: "DISABLED" } });

    const res = await join(
      { productUnitId: productUnit.id, email: "switched-off@example.com", consent: true },
      { cookie: customer.cookie },
    );
    expect(res.statusCode, res.body.slice(0, 200)).toBe(202);
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: productUnit.id },
      { userId: null },
    );
  });

  it("S2c 202 🔴 — the account does not overwrite the address the caller typed (#1039)", async () => {
    // Deliberate, and pinned so the next reader finds a decision: somebody may
    // put a gift on a waitlist, or use a work address for one thing and a
    // personal one for another. The identity says WHO asked; the address says
    // where to write. They are independent and the hook must not merge them.
    const productUnit = await unit();
    const customer = await asUser(app);
    await join(
      { productUnitId: productUnit.id, email: "someone-else@example.com", consent: true },
      { cookie: customer.cookie },
    );
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: productUnit.id },
      { email: "someone-else@example.com", userId: customer.id },
    );
    expect(customer.email, "the fixture is only meaningful if the two differ").not.toBe(
      "someone-else@example.com",
    );
  });

  it("S3 202 — the address is normalised before the unique key, so one row not two", async () => {
    const productUnit = await unit();
    const body = { productUnitId: productUnit.id, consent: true };
    await join({ ...body, email: "Same@Example.com" });
    await join({ ...body, email: "  same@example.com  " });
    expect(await prisma.stockWaitlistEntry.count()).toBe(1);
  });

  it("S4 202 🔒 — three different outcomes, one indistinguishable answer", async () => {
    const productUnit = await unit();
    const body = { productUnitId: productUnit.id, consent: true };

    const fresh = await join({ ...body, email: "new@example.com" });
    const repeat = await join({ ...body, email: "new@example.com" });
    const revived = await join({ ...body, email: "back@example.com" });
    await prisma.stockWaitlistEntry.update({
      where: { productUnitId_email: { productUnitId: productUnit.id, email: "back@example.com" } },
      data: { unsubscribedAt: new Date("2026-01-01T00:00:00.000Z") },
    });
    const afterUnsubscribe = await join({ ...body, email: "back@example.com" });

    // Identical to the caller…
    for (const res of [fresh, repeat, revived, afterUnsubscribe]) {
      expect(res.statusCode).toBe(202);
      expect(res.body).toBe(fresh.body);
    }
    // …and three genuinely different things happened underneath, which is the
    // half that makes "indistinguishable" mean something. Without it the test
    // would pass against an implementation that did nothing at all.
    expect(await prisma.stockWaitlistEntry.count()).toBe(2);
    await expectPersisted(
      "stockWaitlistEntry",
      { email: "back@example.com" },
      { unsubscribedAt: null },
    );
  });

  it("S5 404 — an unknown unit, and that is reasoned rather than sloppy", async () => {
    // Ids are not guessable, and a product's comes from its public page, so
    // this endpoint may say "no such thing" without becoming an oracle. Its
    // serial-verification neighbour makes the opposite decision on purpose.
    expectError(
      await join({ productUnitId: "no-such-unit", email: "a@example.com", consent: true }),
      404,
      "NOT_FOUND",
    );
  });

  it("S6 400 — consent is a literal true, not a boolean", async () => {
    const productUnit = await unit();
    // The row IS the consent record, so a join without it is not a subscription
    // anybody could later justify holding. A schema that merely required a
    // boolean would accept `false`.
    expectValidationError(
      await join({ productUnitId: productUnit.id, email: "a@example.com", consent: false }),
      "consent",
    );
    expectValidationError(
      await join({ productUnitId: productUnit.id, email: "a@example.com" }),
      "consent",
    );
    expectValidationError(
      await join({ productUnitId: productUnit.id, email: "a@example.com", consent: true, nope: 1 }),
      "nope",
    );
    expect(await prisma.stockWaitlistEntry.count()).toBe(0);
  });

  it("S7 202 — the locale is RESOLVED, not read off a memo the plugin has not filled", async () => {
    // `request.localeCode` is filled in an `onSend` hook, which has not run when
    // the handler stores the row — so reading it stored undefined and every
    // waiting visitor was told in the instance default (#685).
    const productUnit = await unit();
    await join(
      { productUnitId: productUnit.id, email: "farsi@example.com", consent: true },
      { locale: "fa" },
    );
    await expectPersisted("stockWaitlistEntry", { email: "farsi@example.com" }, { locale: "fa" });
  });

  it("S8 400 — a malformed address is refused, not stored and discovered later", async () => {
    const productUnit = await unit();
    expectValidationError(
      await join({ productUnitId: productUnit.id, email: "not-an-address", consent: true }),
      "email",
    );
  });

  it("S9 429 — the eleventh join from one address inside a minute", async () => {
    const productUnit = await unit();
    const address = "203.0.113.44";
    let refusedAt = -1;
    for (let n = 0; n < 30 && refusedAt < 0; n += 1) {
      const res = await join(
        { productUnitId: productUnit.id, email: `burst-${n}@example.com`, consent: true },
        { address },
      );
      if (res.statusCode === 429) refusedAt = n;
    }
    expect(refusedAt, "10 a minute, so the 11th is the first refusal").toBe(10);
    expectError(
      await join(
        { productUnitId: productUnit.id, email: "one-more@example.com", consent: true },
        { address },
      ),
      429,
      "RATE_LIMITED",
    );
  });

  it("S10 202 — the answer is one word and carries nothing else", async () => {
    const productUnit = await unit();
    const res = await join({
      productUnitId: productUnit.id,
      email: "quiet@example.com",
      consent: true,
    });
    expect(Object.keys(res.json())).toEqual(["ok"]);
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow();
    expect(res.body, "the token must not travel back in the response").not.toContain(
      row.unsubscribeToken,
    );
    expect(res.body).not.toContain(row.id);
  });
});

describe("POST /inventory/waitlist — by the product a page shows (#1278)", () => {
  /** A published product and its own unit, as the catalogue makes them. */
  async function product(status: "PUBLISHED" | "DRAFT" = "PUBLISHED") {
    const type =
      (await prisma.contentType.findUnique({ where: { key: "product" } })) ??
      (await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      }));
    const entry = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Hat",
        slug: `hat-${uid()}`,
        locale: "en",
        status,
        data: { availability: "sold", price_cents: 1000 },
      },
    });
    const own = await ensureImplicitUnit(entry.id);
    return { entryId: entry.id, unitId: own.id };
  }

  it("S11 202 — the product's id joins its own unit's list", async () => {
    // No public response carries a unit id; the product page has the entry's.
    const { entryId, unitId } = await product();
    const res = await join({ productEntryId: entryId, email: "page@example.com", consent: true });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ ok: true });
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: unitId },
      {
        email: "page@example.com",
      },
    );
  });

  it("🔴 F-453 S15 202 — a published product nobody has stocked yet can be joined", async () => {
    const type =
      (await prisma.contentType.findUnique({ where: { key: "product" } })) ??
      (await prisma.contentType.create({
        data: { key: "product", name: "Product", kind: "COLLECTION" },
      }));
    const fresh = await prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: "Fresh",
        slug: `fresh-${uid()}`,
        locale: "en",
        status: "PUBLISHED",
        data: {},
      },
    });
    expect(
      await prisma.productUnit.count({ where: { translationGroupId: fresh.translationGroupId } }),
    ).toBe(0);
    const res = await join({ productEntryId: fresh.id, email: "fresh@example.com", consent: true });
    expect(res.statusCode).toBe(202);
    const minted = await prisma.productUnit.findFirstOrThrow({
      where: { translationGroupId: fresh.translationGroupId },
    });
    await expectPersisted(
      "stockWaitlistEntry",
      { productUnitId: minted.id },
      { email: "fresh@example.com" },
    );
  });

  it("F-453 S16 404 — a product sold by variant has no unit of its own, and none is minted", async () => {
    const { entryId } = await product();
    const group = (await prisma.entry.findUniqueOrThrow({ where: { id: entryId } }))
      .translationGroupId;
    await prisma.productUnit.updateMany({
      where: { translationGroupId: group },
      data: { isImplicit: false, optionValues: { size: "42" }, optionSignature: "size=42" },
    });
    const res = await join({ productEntryId: entryId, email: "v@example.com", consent: true });
    expectError(res, 404, "NOT_FOUND");
    expect(await prisma.productUnit.count({ where: { translationGroupId: group } })).toBe(1);
  });

  it("S12 404 🔒 — a draft product is answered as no product at all", async () => {
    const { entryId } = await product("DRAFT");
    const draft = await join({ productEntryId: entryId, email: "a@example.com", consent: true });
    const none = await join({
      productEntryId: "no-such-entry",
      email: "a@example.com",
      consent: true,
    });
    expectError(draft, 404, "NOT_FOUND");
    expect(draft.json()).toEqual(none.json());
    expect(await prisma.stockWaitlistEntry.count()).toBe(0);
  });

  it("S14 404 🔒 — a unit named by id answers as its product does", async () => {
    // A draft's unit, a deleted product's unit, and a unit with no product:
    // each the same 404 as a unit that does not exist, and nothing written.
    const draft = await product("DRAFT");
    const deleted = await product();
    await prisma.entry.update({ where: { id: deleted.entryId }, data: { deletedAt: new Date() } });
    const orphan = await prisma.productUnit.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        translationGroupId: `grp-${uid()}`,
        unitOfMeasureId: (await prisma.unitOfMeasure.findFirstOrThrow({ where: { key: "piece" } }))
          .id,
      },
    });
    const none = await join({
      productUnitId: "no-such-unit",
      email: "a@example.com",
      consent: true,
    });
    expectError(none, 404, "NOT_FOUND");
    for (const productUnitId of [draft.unitId, deleted.unitId, orphan.id]) {
      const res = await join({ productUnitId, email: "a@example.com", consent: true });
      expectError(res, 404, "NOT_FOUND");
      expect(res.json()).toEqual(none.json());
    }
    expect(await prisma.stockWaitlistEntry.count()).toBe(0);
  });

  it("S13 400 — one id or the other, not both and not neither", async () => {
    const { entryId, unitId } = await product();
    const both = await join({
      productEntryId: entryId,
      productUnitId: unitId,
      email: "a@example.com",
      consent: true,
    });
    const neither = await join({ email: "a@example.com", consent: true });
    expect([both.statusCode, neither.statusCode]).toEqual([400, 400]);
    expect(await prisma.stockWaitlistEntry.count()).toBe(0);
  });
});

describe("POST /inventory/waitlist/unsubscribe/{token} — stop waiting", () => {
  async function waiting(email = "waiter@example.com") {
    const productUnit = await unit();
    await join({ productUnitId: productUnit.id, email, consent: true });
    return prisma.stockWaitlistEntry.findFirstOrThrow({ where: { email } });
  }

  it("S1 200 — a real token stops the waiting", async () => {
    const row = await waiting();
    const res = await unsubscribe(row.unsubscribeToken);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    const after = await prisma.stockWaitlistEntry.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.unsubscribedAt).not.toBeNull();
  });

  it("S2 200 🔒 — a token that never existed is answered the same, and touches nothing", async () => {
    const row = await waiting();
    const real = await unsubscribe(row.unsubscribeToken);
    await prisma.stockWaitlistEntry.update({
      where: { id: row.id },
      data: { unsubscribedAt: null },
    });

    const garbage = await unsubscribe("not-a-token-anybody-issued");
    // Comparing the bodies proves only that neither threw. The half that makes
    // the claim mean something is that nothing moved: without it the test would
    // pass against an implementation that unsubscribed everybody on a miss.
    expect(garbage.statusCode).toBe(200);
    expect(garbage.body).toBe(real.body);
    await expectPersisted("stockWaitlistEntry", { id: row.id }, { unsubscribedAt: null });
  });

  it("S3 200 — the same token twice, and the first timestamp stands", async () => {
    const row = await waiting();
    await unsubscribe(row.unsubscribeToken);
    const first = await prisma.stockWaitlistEntry.findUniqueOrThrow({ where: { id: row.id } });
    await unsubscribe(row.unsubscribeToken);
    const second = await prisma.stockWaitlistEntry.findUniqueOrThrow({ where: { id: row.id } });
    // `unsubscribedAt: null` is in the `where`, so the second visit matches
    // nothing. That is the difference between idempotent and "answers 200 twice".
    expect(second.unsubscribedAt).toEqual(first.unsubscribedAt);
  });

  it("S4 200 — a token names one row, not an address", async () => {
    const productUnit = await unit();
    for (const email of ["one@example.com", "two@example.com"]) {
      await join({ productUnitId: productUnit.id, email, consent: true });
    }
    const one = await prisma.stockWaitlistEntry.findFirstOrThrow({
      where: { email: "one@example.com" },
    });
    await unsubscribe(one.unsubscribeToken);
    await expectPersisted(
      "stockWaitlistEntry",
      { email: "two@example.com" },
      {
        unsubscribedAt: null,
      },
    );
  });

  it("S5 — an unsubscribed address can rejoin, so a prefetcher costs a notification not a subscription", async () => {
    const row = await waiting("prefetched@example.com");
    await unsubscribe(row.unsubscribeToken);
    await join({
      productUnitId: row.productUnitId,
      email: "prefetched@example.com",
      consent: true,
    });
    await expectPersisted("stockWaitlistEntry", { id: row.id }, { unsubscribedAt: null });
  });

  it("S6 400 — an over-long token is refused by the SCHEMA, in the envelope (#1035)", async () => {
    // 🔴 Was 414 with `FST_ERR_MAX_PARAM_LENGTH` and a string where the envelope
    // has an object. `unsubscribeParamsSchema` declares 128 and Fastify's
    // `maxParamLength` defaulted to 100, so the router refused first — during
    // matching, where `setErrorHandler` cannot reach. #876 made the declared
    // bound the real one.
    expectValidationError(await unsubscribe("t".repeat(129)));
  });

  it("S7 429 — the twenty-first request from one address inside a minute", async () => {
    const address = "203.0.113.55";
    let refusedAt = -1;
    for (let n = 0; n < 40 && refusedAt < 0; n += 1) {
      if ((await unsubscribe(`token-${n}`, address)).statusCode === 429) refusedAt = n;
    }
    expect(refusedAt, "20 a minute, so the 21st is the first refusal").toBe(20);
  });
});

describe("GET /inventory/waitlist/unsubscribe/{token} — what leaving would do (F-454)", () => {
  it("🔴 F-454 S1 200 — a link followed by a scanner changes nothing, and answers the same for any token", async () => {
    const productUnit = await unit();
    await join({ productUnitId: productUnit.id, email: "scanned@example.com", consent: true });
    const row = await prisma.stockWaitlistEntry.findFirstOrThrow({
      where: { email: "scanned@example.com" },
    });
    const get = (token: string) =>
      app.inject({
        method: "GET",
        url: `/inventory/waitlist/unsubscribe/${encodeURIComponent(token)}`,
        remoteAddress: testAddress,
      });
    const real = await get(row.unsubscribeToken);
    const garbage = await get("not-a-token-anybody-issued");
    expect(real.statusCode).toBe(200);
    expect(real.json()).toEqual({ ok: true, action: "unsubscribe", confirmWith: "POST" });
    expect(garbage.json()).toEqual(real.json());
    await expectPersisted("stockWaitlistEntry", { id: row.id }, { unsubscribedAt: null });
  });
});
