import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { FastifyInstance } from "fastify";
import type { EntryStatus } from "../../../src/generated/prisma/client.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../../src/services/notifications/notify.js", () => notifyMock);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdminWithCapability, giveSystemRole } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { bustCurrencyCache } = await import("../../../src/services/currency/currency.service.js");
const { bustSaleRules } = await import("../../../src/services/commerce/sale-rules/resolve.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { reserveProduct } = await import("../../../src/repositories/cart/reservation.repository.js");

/**
 * The order desk's lookups (T30.86) — the three search surfaces.
 *
 * ## What already exists
 *
 * `test/integration/order-desk-lookups.test.ts` covers a piece found by
 * reference with its availability and hold, a sold piece marked unsellable, the
 * customer summary's field list, the one-character refusal, the 403 on all
 * three, the audit row, the address list scoped to its customer, an unpublished
 * piece needing its own capability, and a rate limit that trips.
 *
 * That is thorough, and four of this bundle's ten acceptance criteria ask for
 * something those tests do not show. Each is marked where it is asserted:
 *
 * - **AC2** asks which LAYER controls the customer field list — and names the
 *   experiment: relax `additionalProperties` and watch a field appear. A key
 *   enumeration alone cannot say whether the schema or the `select` is doing it.
 * - **AC6** asks that a customer with no addresses and a customer who does not
 *   exist answer IDENTICALLY. The existing test asserts scoping, which is a
 *   different claim: scoping stops A reading B's rows, and this stops anyone
 *   asking whether B has an account at all.
 * - **AC7** asks that the customer search is limited MORE TIGHTLY than the piece
 *   search. The existing test hammers one endpoint and asserts `> 0`, which is
 *   true of any limit at all and says nothing about the pair.
 * - **AC8**'s closed holder shape lives in the reservations file beside it.
 */

let app: FastifyInstance;
let adminCookie: string;
let adminId: string;
let deskOnlyCookie: string;
let ordersOnlyCookie: string;
let nextSlug = 0;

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

  const admin = await prisma.user.create({ data: { email: "desk@example.test", role: "ADMIN" } });
  await giveSystemRole(admin.id, "super_admin");
  adminId = admin.id;
  adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

  // The desk, and nothing else — no `order_desk.unpublished`.
  deskOnlyCookie = (await asAdminWithCapability(app, ["order_desk:manage"])).cookie;
  ordersOnlyCookie = (await asAdminWithCapability(app, ["orders:manage"])).cookie;
  await invalidateUser(adminId);
});

const H = () => ({ cookie: adminCookie });

function get(url: string, headers?: Record<string, string>) {
  return app.inject({ method: "GET", url, ...(headers ? { headers } : {}) });
}

async function makePiece(reference: string, status: EntryStatus = "PUBLISHED"): Promise<string> {
  const type = await prisma.contentType.findUniqueOrThrow({ where: { key: "product" } });
  const slug = `piece-${(nextSlug += 1)}`;
  const entry = await prisma.entry.create({
    data: {
      contentTypeId: type.id,
      title: `Bag ${reference}`,
      slug,
      status,
      data: { price_cents: 120000, availability: "in_stock", reference },
    },
  });
  return entry.id;
}

const makeCustomer = (email: string, overrides: Record<string, unknown> = {}) =>
  prisma.user.create({ data: { email, ...overrides } });

// --- GET /admin/orders/drafts/lookup/customers ------------------------------

describe("GET /admin/orders/drafts/lookup/customers — finding the person on the phone", () => {
  it("finds by email and by phone, which are two different inputs", async () => {
    await makeCustomer("giulia@example.test", {
      firstName: "Giulia",
      lastName: "Rossi",
      phone: "+390000001",
    });
    const byEmail = await get("/admin/orders/drafts/lookup/customers?q=giulia", H());
    expect(byEmail.statusCode).toBe(200);
    expect(byEmail.json().customers).toHaveLength(1);

    const byPhone = await get("/admin/orders/drafts/lookup/customers?q=%2B390000001", H());
    expect(byPhone.statusCode).toBe(200);
    expect(byPhone.json().customers.map((c: { email: string }) => c.email)).toEqual([
      "giulia@example.test",
    ]);
  });

  it("answers an empty set with an empty array, not a 404", async () => {
    const res = await get("/admin/orders/drafts/lookup/customers?q=nobody-here", H());
    expect(res.statusCode).toBe(200);
    expect(res.json().customers).toEqual([]);
  });

  it("returns the declared summary and nothing else", async () => {
    await makeCustomer("carla@example.test", {
      firstName: "Carla",
      lastName: "Bianchi",
      phone: "+390000002",
      locale: "it",
      status: "ACTIVE",
    });
    const res = await get("/admin/orders/drafts/lookup/customers?q=carla", H());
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
  });

  it("422s a one-character query rather than answering it", async () => {
    expectError(await get("/admin/orders/drafts/lookup/customers?q=a", H()), 422);
  });

  it("400s a missing query and an undeclared parameter", async () => {
    expectError(await get("/admin/orders/drafts/lookup/customers", H()), 400, "REQUEST_VALIDATION");
    expectError(
      await get("/admin/orders/drafts/lookup/customers?q=carla&limit=9999", H()),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("audits the search even when it returned nothing at all", async () => {
    // The criterion's word is "unconditionally". A search that found no one is
    // still a search of the customer database, and it leaves no other trace —
    // so an audit written only on the hit path is the one that matters.
    await get("/admin/orders/drafts/lookup/customers?q=nobody-at-all", H());
    const rows = await prisma.auditLog.findMany({
      where: { action: "order_desk.customer_search" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(adminId);
    expect(rows[0]?.metadata).toMatchObject({ query: "nobody-at-all", hits: 0 });
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    expectError(await get("/admin/orders/drafts/lookup/customers?q=abc"), 401);
    expectError(
      await get("/admin/orders/drafts/lookup/customers?q=abc", {
        cookie: "access_token=not.a.jwt",
      }),
      401,
    );
    expectError(
      await get("/admin/orders/drafts/lookup/customers?q=abc", { cookie: ordersOnlyCookie }),
      403,
    );
  });
});

// --- GET /admin/orders/drafts/lookup/customers/{userId}/addresses -----------

describe("GET /admin/orders/drafts/lookup/customers/{userId}/addresses — their addresses", () => {
  it("returns that customer's addresses and not another's", async () => {
    const mine = await makeCustomer("mine@example.test");
    const theirs = await makeCustomer("theirs@example.test");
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
        address1: "Elsewhere 9",
        city: "Milan",
        zip: "20100",
        countryCode: "IT",
      },
    });
    const res = await get(`/admin/orders/drafts/lookup/customers/${mine.id}/addresses`, H());
    expect(res.statusCode).toBe(200);
    const cities = res.json().addresses.map((a: { city: string }) => a.city);
    expect(cities).toEqual(["Rome"]);
  });

  it("🔴 answers identically for a customer with no addresses and one who does not exist", async () => {
    // AC6. Scoping and this are different claims: scoping stops operator A
    // reading customer B's rows; this stops ANY operator using the endpoint to
    // ask whether an account exists. A 404 for the unknown id and a 200 for the
    // empty one would make this an account-enumeration oracle behind a
    // capability that is handed to every desk clerk.
    const empty = await makeCustomer("no-addresses@example.test");
    const real = await get(`/admin/orders/drafts/lookup/customers/${empty.id}/addresses`, H());
    const fake = await get("/admin/orders/drafts/lookup/customers/no-such-user/addresses", H());

    expect([real.statusCode, fake.statusCode]).toEqual([200, 200]);
    expect(real.json()).toEqual({ addresses: [] });
    expect(fake.json()).toEqual(real.json());
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    const url = "/admin/orders/drafts/lookup/customers/whoever/addresses";
    expectError(await get(url), 401);
    expectError(await get(url, { cookie: "access_token=not.a.jwt" }), 401);
    expectError(await get(url, { cookie: ordersOnlyCookie }), 403);
  });
});

// --- GET /admin/orders/drafts/lookup/pieces ---------------------------------

describe("GET /admin/orders/drafts/lookup/pieces — finding the piece being discussed", () => {
  it("finds a sellable piece by reference, with its price", async () => {
    await makePiece("REF-ALPHA");
    const res = await get("/admin/orders/drafts/lookup/pieces?q=REF-ALPHA", H());
    expect(res.statusCode).toBe(200);
    const [piece] = res.json().pieces;
    expect(piece.reference).toBe("REF-ALPHA");
    expect(piece.sellable).toBe(true);
  });

  it("marks an unsellable piece rather than hiding it", async () => {
    const sold = await makePiece("REF-SOLD");
    await prisma.entry.update({
      where: { id: sold },
      data: { data: { price_cents: 120000, availability: "sold", reference: "REF-SOLD" } },
    });
    const res = await get("/admin/orders/drafts/lookup/pieces?q=REF-SOLD", H());
    const [piece] = res.json().pieces;
    // Hiding it answers the operator's question with silence, which is the
    // failure mode: they ask again, or they promise it on the phone.
    expect(piece).toBeDefined();
    expect(piece.sellable).toBe(false);
  });

  it("an unpublished piece is absent for an operator without that capability", async () => {
    await makePiece("REF-SECRET", "DRAFT");
    const privileged = await get("/admin/orders/drafts/lookup/pieces?q=REF-SECRET", H());
    expect(privileged.json().pieces).toHaveLength(1);

    const ordinary = await get("/admin/orders/drafts/lookup/pieces?q=REF-SECRET", {
      cookie: deskOnlyCookie,
    });
    // Absent, not refused: someone who may not sell it has no business knowing
    // it exists, and a 403 would tell them it does.
    expect(ordinary.statusCode).toBe(200);
    expect(ordinary.json().pieces).toEqual([]);
  });

  it("422s a one-character query; 400s a missing one", async () => {
    expectError(await get("/admin/orders/drafts/lookup/pieces?q=R", H()), 422);
    expectError(await get("/admin/orders/drafts/lookup/pieces", H()), 400, "REQUEST_VALIDATION");
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    expectError(await get("/admin/orders/drafts/lookup/pieces?q=REF"), 401);
    expectError(
      await get("/admin/orders/drafts/lookup/pieces?q=REF", { cookie: "access_token=not.a.jwt" }),
      401,
    );
    expectError(
      await get("/admin/orders/drafts/lookup/pieces?q=REF", { cookie: ordersOnlyCookie }),
      403,
    );
  });
});

// --- the pair, rather than one endpoint at a time ----------------------------

describe("GET /admin/orders/drafts/lookup/pieces — the two budgets, compared", () => {
  /** How many calls this actor gets through before the first 429. */
  const budgetOf = async (url: string, cookie: string): Promise<number> => {
    for (let sent = 0; sent < 200; sent += 1) {
      const res = await get(url, { cookie });
      if (res.statusCode === 429) return sent;
      expect([url, res.statusCode]).toEqual([url, 200]);
    }
    return 200;
  };

  it("🔴 the customer search is limited more tightly than the piece search", async () => {
    // AC7's claim is a COMPARISON, and a comparison needs both numbers. The
    // existing coverage hammers the customer endpoint and asserts that some
    // call was refused, which is true of any limit whatever — including two
    // limits set to the same number, which is the configuration this criterion
    // exists to forbid.
    //
    // A fresh actor per endpoint, because the limiter keys on the actor and
    // lives in REDIS: `resetDatabase()` does not clear it, so a budget spent by
    // an earlier scenario in this file would still be spent here.
    await makePiece("REF-BUDGET");
    const forPieces = await asAdminWithCapability(app, ["order_desk:manage"]);
    const forCustomers = await asAdminWithCapability(app, ["order_desk:manage"]);

    const pieces = await budgetOf("/admin/orders/drafts/lookup/pieces?q=REF", forPieces.cookie);
    const customers = await budgetOf(
      "/admin/orders/drafts/lookup/customers?q=abc",
      forCustomers.cookie,
    );

    // Measured: 30 and 60. The exact pair is not asserted — it moves with
    // `RATE_LIMIT_MAX`, and `effectiveLimit` takes the stricter of the tier and
    // the route's own number, so a deployment could legitimately clamp both.
    // What may not happen is the two collapsing to one budget.
    expect(
      customers,
      `the customer search allowed ${customers} and the piece search ${pieces}`,
    ).toBeLessThan(pieces);
  });

  it("the budget is the operator's, not the deployment's", async () => {
    // The premise the comparison rests on. If the limiter keyed on anything
    // shared — the address, or nothing at all — the second measurement above
    // would start with the first one's budget already spent, and the
    // comparison would be measuring the ORDER of the two calls.
    await makePiece("REF-SHARED");
    const first = await asAdminWithCapability(app, ["order_desk:manage"]);
    const second = await asAdminWithCapability(app, ["order_desk:manage"]);

    const spent = await budgetOf("/admin/orders/drafts/lookup/customers?q=abc", first.cookie);
    expect(spent).toBeGreaterThan(0);
    const fresh = await get("/admin/orders/drafts/lookup/customers?q=abc", {
      cookie: second.cookie,
    });
    expect(fresh.statusCode, "a second operator inherited the first one's spent budget").toBe(200);
  });
});

// --- GET /admin/reservations/ ------------------------------------------------

describe("GET /admin/reservations/ — the pieces currently being held", () => {
  it("names a guest holder without the cart token, under a closed shape", async () => {
    const piece = await makePiece("REF-GUEST");
    // An explicit, recognisable token, so the assertion is about the token
    // being kept OUT rather than about it being absent anyway — the shape of
    // check a body-wide search needs to be worth making.
    const cart = await prisma.cart.create({ data: { token: "guest-token-do-not-leak" } });
    await reserveProduct(piece, cart.id, new Date(Date.now() + 3_600_000));

    const res = await get("/admin/reservations", H());
    expect(res.statusCode).toBe(200);

    // 🔴 BOTH assertions below are kept, and neither subsumes the other. Two
    // sabotages settled it rather than an argument:
    //
    //   a `cart` object added to the holder → the KEY LIST catches it;
    //      the body search does not, because the select carries no token.
    //   the token placed in the declared `email` field → the BODY SEARCH
    //      catches it; the key list does not, because no key was added.
    //
    // One is about the shape, the other about the value, and a leak can be
    // either. Dropping one as redundant would have been the obvious tidy-up.
    expect(res.body).not.toContain("guest-token-do-not-leak");

    const [hold] = res.json().holds;
    expect(Object.keys(hold.holder).sort()).toEqual([
      "email",
      "kind",
      "name",
      "orderId",
      "phone",
      "userId",
    ]);
    expect(hold.holder.kind).toBe("guest");
  });

  it("lists a hold whose cart was deleted, marked orphaned", async () => {
    const piece = await makePiece("REF-ORPHAN");
    const cart = await prisma.cart.create({ data: {} });
    await reserveProduct(piece, cart.id, new Date(Date.now() + 3_600_000));
    await prisma.cart.delete({ where: { id: cart.id } });

    const holds = (await get("/admin/reservations", H())).json().holds;
    expect(holds).toHaveLength(1);
    expect(holds[0].holder.kind).toBe("orphaned");
  });

  it("🔴 a hold past its expiry is not 'active', even before the sweep runs", async () => {
    // AC10. The row still says ACTIVE — the sweep is what changes that, and it
    // runs on a schedule. An operator told a piece is still held when its time
    // has passed will refuse a sale that should have gone through, so "active"
    // has to mean active AND in date, computed at read time.
    const live = await makePiece("REF-LIVE");
    const stale = await makePiece("REF-STALE");
    await reserveProduct(live, null, new Date(Date.now() + 3_600_000));
    const staleHold = await reserveProduct(stale, null, new Date(Date.now() + 3_600_000));
    expect(staleHold, "the fixture failed to hold REF-STALE").not.toBeNull();
    await prisma.reservation.update({
      where: { id: staleHold!.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: staleHold!.id } })).status,
      "the fixture did not leave the stale hold ACTIVE, so the scenario proves nothing",
    ).toBe("ACTIVE");

    const active = (await get("/admin/reservations?status=active", H())).json().holds;
    expect(active.map((h: { reference: string }) => h.reference)).toEqual(["REF-LIVE"]);
  });

  it("🔴 400s a status outside the declared set — a status this route does not declare", async () => {
    expectError(await get("/admin/reservations?status=whatever", H()), 400, "REQUEST_VALIDATION");
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    expectError(await get("/admin/reservations"), 401);
    expectError(await get("/admin/reservations", { cookie: "access_token=not.a.jwt" }), 401);
    expectError(await get("/admin/reservations", { cookie: ordersOnlyCookie }), 403);
  });
});

// --- POST /admin/reservations/{id}/extend ------------------------------------

const post = (url: string, payload: unknown, headers?: Record<string, string>) =>
  app.inject({ method: "POST", url, payload, ...(headers ? { headers } : {}) } as never);

const heldPiece = async (reference: string, ms = 3_600_000) => {
  const piece = await makePiece(reference);
  const hold = await reserveProduct(piece, null, new Date(Date.now() + ms));
  // 🔴 `reserveProduct` answers null when the piece could NOT be held — which
  // is a fixture that quietly tests nothing, not a typing inconvenience. The
  // strict test project is what asked the question; the assertion is the answer
  // worth keeping, for the same reason T30.49's claim fixture states its own
  // premise.
  expect(hold, `the fixture failed to hold ${reference}`).not.toBeNull();
  return { piece, hold: hold! };
};

describe("POST /admin/reservations/{id}/extend — keeping a piece off the shelf for longer", () => {
  it("moves the expiry forward and leaves the hold active throughout", async () => {
    const { hold } = await heldPiece("REF-EXTEND");
    const before = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });

    const res = await post(
      `/admin/reservations/${hold.id}/extend`,
      { hours: 1, reason: "Customer is deciding." },
      H(),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.expiresAt.getTime()).toBeGreaterThan(before.expiresAt.getTime());
    // The row is UPDATED, never released and re-taken — there must be no window
    // in which the piece was back on the shelf.
    expect(after.status).toBe("ACTIVE");
    expect(after.id).toBe(before.id);
  });

  it("🔴 400s a body with no reason — a status this route does not declare", async () => {
    const { hold } = await heldPiece("REF-NOREASON");
    expectError(await post(`/admin/reservations/${hold.id}/extend`, { hours: 1 }, H()), 400);
  });

  it("400s an hours value of zero, which the schema excludes", async () => {
    const { hold } = await heldPiece("REF-ZERO");
    expectError(
      await post(`/admin/reservations/${hold.id}/extend`, { hours: 0, reason: "why" }, H()),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("404s a hold that does not exist", async () => {
    expectError(
      await post("/admin/reservations/no-such-hold/extend", { hours: 1, reason: "why" }, H()),
      404,
    );
  });

  it("refuses an already-expired hold rather than resurrecting it", async () => {
    const { hold } = await heldPiece("REF-DEAD");
    await prisma.reservation.update({
      where: { id: hold.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const res = await post(
      `/admin/reservations/${hold.id}/extend`,
      { hours: 1, reason: "one more day" },
      H(),
    );
    expect([409, 422]).toContain(res.statusCode);
    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.expiresAt.getTime()).toBeLessThan(Date.now());
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    const { hold } = await heldPiece("REF-AUTH-E");
    const body = { hours: 1, reason: "why" };
    expectError(await post(`/admin/reservations/${hold.id}/extend`, body), 401);
    expectError(
      await post(`/admin/reservations/${hold.id}/extend`, body, {
        cookie: "access_token=not.a.jwt",
      }),
      401,
    );
    expectError(
      await post(`/admin/reservations/${hold.id}/extend`, body, { cookie: ordersOnlyCookie }),
      403,
    );
  });
});

// --- POST /admin/reservations/{id}/release -----------------------------------

describe("POST /admin/reservations/{id}/release — letting a held piece go now", () => {
  it("puts the piece back in stock and leaves the hold not active", async () => {
    const { piece, hold } = await heldPiece("REF-RELEASE");
    const res = await post(
      `/admin/reservations/${hold.id}/release`,
      { reason: "Customer withdrew." },
      H(),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.status).not.toBe("ACTIVE");
    const entry = await prisma.entry.findUniqueOrThrow({ where: { id: piece } });
    expect((entry.data as { availability?: unknown }).availability).toBe("in_stock");
  });

  it("🔴 400s a body with no reason — a status this route does not declare", async () => {
    const { hold } = await heldPiece("REF-REL-NOREASON");
    expectError(await post(`/admin/reservations/${hold.id}/release`, {}, H()), 400);
  });

  it("404s a hold that does not exist", async () => {
    expectError(await post("/admin/reservations/no-such-hold/release", { reason: "x" }, H()), 404);
  });

  it("refuses a second release rather than releasing twice", async () => {
    const { hold } = await heldPiece("REF-TWICE");
    const first = await post(`/admin/reservations/${hold.id}/release`, { reason: "once" }, H());
    expect(first.statusCode).toBe(200);
    const second = await post(`/admin/reservations/${hold.id}/release`, { reason: "twice" }, H());
    expect([409, 422]).toContain(second.statusCode);
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    const { hold } = await heldPiece("REF-AUTH-R");
    expectError(await post(`/admin/reservations/${hold.id}/release`, { reason: "x" }), 401);
    expectError(
      await post(
        `/admin/reservations/${hold.id}/release`,
        { reason: "x" },
        {
          cookie: "access_token=not.a.jwt",
        },
      ),
      401,
    );
    expectError(
      await post(
        `/admin/reservations/${hold.id}/release`,
        { reason: "x" },
        {
          cookie: ordersOnlyCookie,
        },
      ),
      403,
    );
  });
});

// --- POST /admin/reservations/{id}/convert -----------------------------------

describe("POST /admin/reservations/{id}/convert — moving a held piece onto a draft", () => {
  /** A draft to convert onto, opened through the desk rather than written by hand. */
  const draftOrder = async (): Promise<string> => {
    const piece = await makePiece(`REF-DRAFT-${nextSlug}`);
    const customer = await makeCustomer(`draft-${nextSlug}@example.test`);
    const res = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customer.id, lines: [{ productEntryId: piece }] },
    });
    expect([res.statusCode, res.body]).toEqual([201, res.body]);
    return res.json().order.id;
  };

  /**
   * Converting mutates the DRAFT, so it carries the draft's version — but this
   * route does not declare `draftMutationHeadersSchema`, so the refusal comes
   * from the service and not from the schema. See the asymmetry scenario below.
   */
  const withVersion = async (orderId: string) => ({
    ...H(),
    "if-match": String((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version),
  });

  it("moves the hold onto the draft rather than releasing and re-taking it", async () => {
    const orderId = await draftOrder();
    const { hold } = await heldPiece("REF-CONVERT");

    const res = await post(
      `/admin/reservations/${hold.id}/convert`,
      { orderId },
      await withVersion(orderId),
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    // The same row, now owned by the draft. A released-and-re-taken piece would
    // be a NEW hold, and the gap between the two is a window a concurrent buyer
    // can take the piece through.
    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.orderId).toBe(orderId);
    expect(after.status).toBe("ACTIVE");
  });

  it("🔴 400s a body with no order — a status this route does not declare", async () => {
    const { hold } = await heldPiece("REF-CONV-NOORDER");
    expectError(await post(`/admin/reservations/${hold.id}/convert`, {}, H()), 400);
  });

  it("404s a hold that does not exist", async () => {
    const orderId = await draftOrder();
    expectError(
      await post(
        "/admin/reservations/no-such-hold/convert",
        { orderId },
        await withVersion(orderId),
      ),
      404,
    );
  });

  it("🔴 refuses a missing version with 422, where the desk's own routes answer 400", async () => {
    // The same rule — send the version you read — enforced at a different layer
    // and answered with a different status. The desk's mutations declare
    // `draftMutationHeadersSchema`, so Fastify refuses before the handler with
    // 400 REQUEST_VALIDATION. This route does not, so the SERVICE refuses with
    // 422 VALIDATION_FAILED and the same sentence.
    //
    // Both are defensible; the pair is not obvious, and a client that switched
    // on the status would handle one and not the other. Pinned from both sides
    // rather than filed, on the same reasoning as T30.49's 200-not-204 delete.
    const orderId = await draftOrder();
    const { hold } = await heldPiece("REF-CONV-NOVERSION");
    const res = await post(`/admin/reservations/${hold.id}/convert`, { orderId }, H());
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.message).toContain("If-Match");
  });

  it("refuses a hold that has already been released", async () => {
    const orderId = await draftOrder();
    const { hold } = await heldPiece("REF-CONV-GONE");
    await post(`/admin/reservations/${hold.id}/release`, { reason: "gone" }, H());
    const res = await post(
      `/admin/reservations/${hold.id}/convert`,
      { orderId },
      await withVersion(orderId),
    );
    expect([409, 422]).toContain(res.statusCode);
  });

  it("refuses an order that is no longer a draft, without moving the hold", async () => {
    // 🔴 The first draft of this scenario passed an id that does not exist, and
    // it passed for the wrong reason: the version check runs first, so it was
    // answering 422 about a missing If-Match and never reached the order at
    // all. An ABANDONED draft is a real order in a state the desk may not build
    // on, and it has a version to send — so the refusal under test is the one
    // the scenario names.
    const orderId = await draftOrder();
    await app.inject({
      method: "POST",
      url: `/admin/orders/drafts/${orderId}/abandon`,
      headers: await withVersion(orderId),
      payload: {},
    });
    const { hold } = await heldPiece("REF-CONV-NOTDRAFT");

    const res = await post(
      `/admin/reservations/${hold.id}/convert`,
      { orderId },
      await withVersion(orderId),
    );
    expect([404, 409, 422]).toContain(res.statusCode);
    expect(res.statusCode).toBe(409);

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.orderId).toBeNull();
    expect(after.status).toBe("ACTIVE");
  });

  it("401s with no cookie and with a garbage token; 403s an orders-only admin", async () => {
    const orderId = await draftOrder();
    const { hold } = await heldPiece("REF-AUTH-C");
    expectError(await post(`/admin/reservations/${hold.id}/convert`, { orderId }), 401);
    expectError(
      await post(
        `/admin/reservations/${hold.id}/convert`,
        { orderId },
        {
          cookie: "access_token=not.a.jwt",
        },
      ),
      401,
    );
    expectError(
      await post(
        `/admin/reservations/${hold.id}/convert`,
        { orderId },
        {
          cookie: ordersOnlyCookie,
        },
      ),
      403,
    );
  });
});

describe("POST /admin/reservations/{id}/convert — a piece no longer published (F-084)", () => {
  /** A draft to convert onto, and a hold on a piece that has since been unpublished. */
  const setup = async () => {
    const draftPiece = await makePiece(`REF-F084-D-${nextSlug}`);
    const customer = await makeCustomer(`f084-${nextSlug}@example.test`);
    const opened = await app.inject({
      method: "POST",
      url: "/admin/orders/drafts",
      headers: H(),
      payload: { userId: customer.id, lines: [{ productEntryId: draftPiece }] },
    });
    expect([opened.statusCode, opened.body]).toEqual([201, opened.body]);
    const orderId = opened.json().order.id as string;
    const { piece, hold } = await heldPiece(`REF-F084-H-${nextSlug}`);
    await prisma.entry.update({ where: { id: piece }, data: { status: "DRAFT" } });
    const version = String(
      (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).version,
    );
    return { orderId, piece, hold, version };
  };

  it("🔴 F-084 — refuses to move the hold of an unpublished piece onto a draft, and moves nothing", async () => {
    const { orderId, piece, hold, version } = await setup();
    const operator = await asAdminWithCapability(app, ["order_desk:manage"]);
    const lines = await prisma.orderLine.count({ where: { orderId } });

    const res = await post(
      `/admin/reservations/${hold.id}/convert`,
      { orderId },
      { cookie: operator.cookie, "if-match": version },
    );
    expectError(res, 422, "VALIDATION_FAILED");
    expect(res.json().error.details.fields).toHaveProperty("productEntryId");

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.orderId, "the hold stayed where it was").toBeNull();
    expect(after.status).toBe("ACTIVE");
    expect(await prisma.orderLine.count({ where: { orderId } })).toBe(lines);
    expect(await prisma.orderLine.count({ where: { productEntryId: piece } })).toBe(0);
  });

  it("F-084 — moves it for an operator holding order_desk.unpublished.create", async () => {
    const { orderId, piece, hold, version } = await setup();
    const operator = await asAdminWithCapability(app, [
      "order_desk:manage",
      "order_unpublished:manage",
    ]);

    const res = await post(
      `/admin/reservations/${hold.id}/convert`,
      { orderId },
      { cookie: operator.cookie, "if-match": version },
    );
    expect([res.statusCode, res.body]).toEqual([200, res.body]);

    const after = await prisma.reservation.findUniqueOrThrow({ where: { id: hold.id } });
    expect(after.orderId).toBe(orderId);
    expect(after.status).toBe("ACTIVE");
    expect(await prisma.orderLine.count({ where: { orderId, productEntryId: piece } })).toBe(1);
  });
});

// --- the reservations surface's declared statuses ----------------------------

describe("GET /admin/reservations/ — the hold desk's declared statuses", () => {
  const holdRoutes = () => {
    const spec = app.swagger() as { paths: Record<string, Record<string, unknown>> };
    const rows: { route: string; can400: boolean; declares400: boolean }[] = [];
    for (const [path, methods] of Object.entries(spec.paths)) {
      if (!path.startsWith("/admin/reservations")) continue;
      for (const [method, operation] of Object.entries(methods)) {
        const op = operation as {
          responses?: Record<string, unknown>;
          parameters?: { in: string; required?: boolean }[];
          requestBody?: { content?: Record<string, { schema?: { required?: string[] } }> };
        };
        const declared = Object.keys(op.responses ?? {});
        const requiredBody =
          (op.requestBody?.content?.["application/json"]?.schema?.required?.length ?? 0) > 0;
        const closedQuery = (op.parameters ?? []).some((q) => q.in === "query");
        rows.push({
          route: `${method.toUpperCase()} ${path}`,
          can400: requiredBody || closedQuery,
          declares400: declared.includes("400"),
        });
      }
    }
    return rows;
  };

  it("the derivation reaches all four hold routes", () => {
    // The premise. A prefix that stopped matching would leave the scenario
    // below vacuously true — which is exactly how a check stops checking.
    const rows = holdRoutes();
    expect(rows.map((row) => row.route).sort()).toEqual([
      "GET /admin/reservations/",
      "POST /admin/reservations/{id}/convert",
      "POST /admin/reservations/{id}/extend",
      "POST /admin/reservations/{id}/release",
    ]);
    expect(rows.every((row) => row.can400)).toBe(true);
  });

  // #994, closed in wave 7 (W7.5's helper declared the 400 that 425 operations
  // were already answering). It was skipped while the declaration was short —
  // "the behaviour is right and the declaration is short" — and a skip naming a
  // closed issue is a repair with no pin, so it is switched on rather than
  // deleted: it either passes, and the repair now has one, or it fails and the
  // issue was closed early.
  it("every hold route that can refuse with 400 declares it (#994)", () => {
    const short = holdRoutes().filter((row) => row.can400 && !row.declares400);
    expect(short.map((row) => row.route)).toEqual([]);
  });
});
