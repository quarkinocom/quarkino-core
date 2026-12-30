import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  contentScheduleQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  exchangeRateQueue: { add: vi.fn() },
  orderAutoTransitionQueue: { add: vi.fn() },
  commerceOpsAlertQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asAdminWithout, asUser } =
  await import("../../helpers/actors.js");
const { expectError, expectNoPii, expectValidationError } =
  await import("../../helpers/contract.js");
const { expectGone, expectPersisted, expectRowCount } = await import("../../helpers/round-trip.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
const { resolveCartDiscounts } =
  await import("../../../src/services/coupon/coupon-cart.service.js");
const { deleteCoupon } = await import("../../../src/repositories/coupon/coupon.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { claimCouponRedemption } =
  await import("../../../src/services/coupon/redemption.service.js");

/**
 * Admin coupons, through the API (M30 T30.46, #615).
 *
 * Five endpoints that decide what a shop gives away. `test/integration/admin-coupons.test.ts`
 * already proves the CRUD skeleton — 201, 409, 400, 404 — so nothing here restates it; what this
 * file adds is the part a status code cannot show.
 *
 * Four findings are pinned here, each as a scenario written the way it SHOULD behave and skipped
 * against its issue rather than weakened into a passing assertion. A ✅ row is one whose issue has
 * since closed and whose scenario is now LIVE — a skip left behind after its repair is a fix with
 * no pin:
 *
 * - ✅ **#826** a coupon created by a non-root organisation landed in the ROOT organisation, and
 *   the creator got a 404 on the id they were just handed. Closed; S13 is live and pins it.
 * - 🔴 **#828** rule configs are not validated at write time, so `{ maxTotal: "5" }` is an
 *   UNCAPPED coupon and `SCOPE { includeProducts: "p1" }` discounts the whole cart.
 * - 🔴 **#829** two concurrent redemptions of a single-use coupon both succeed — the #119 shape,
 *   named in advance by this bundle's first acceptance criterion.
 * - 🔴 **#830** `PATCH …/{id}` silently ignores `rules` once the rulebook has a published
 *   version, answers 200, and echoes the ignored value back.
 *
 * The one structural thing worth saying up front: **all five permissions expand from the single
 * `coupons:manage` capability** (`legacy-aliases.ts`: `{ resources: ["coupons"], actions: MANAGE }`).
 * An operator who may read the code list but not edit it is not expressible today, so every
 * `forbidden` scenario below denies all five together — the refusal that exists, not the one the
 * five permission names imply.
 */

let app: FastifyInstance;
let seq = 0;
const unique = () => `${(seq += 1)}${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
});

const get = (path: string, cookie?: string) =>
  app.inject({ method: "GET", url: path, ...(cookie ? { headers: { cookie } } : {}) });
const post = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "POST", url: path, headers: { cookie }, payload });
const patch = (path: string, cookie: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: path, headers: { cookie }, payload });
const del = (path: string, cookie?: string) =>
  app.inject({ method: "DELETE", url: path, ...(cookie ? { headers: { cookie } } : {}) });

const PERCENT_10 = [{ type: "PERCENTAGE", config: { percent: 10 } }];
/** Well-formed but matches nothing — the `notfound` class's subject. */
const MISSING_ID = "clzz00000000000000000000";

/** A coupon authored the way the endpoint authors one, so fixtures and reality agree. */
/**
 * What a cart is actually discounted by this code, in minor units.
 *
 * The claim these scenarios make is about the CART, not about a column: a 200
 * and a stored row proved nothing here, because the resolver prefers the
 * rulebook's published version and reads the column only in its absence.
 */
async function discountFor(couponId: string): Promise<number> {
  const buyer = await asUser(app);
  const result = await resolveCartDiscounts(
    { userId: buyer.id, organizationId: "org_root", coupons: [{ couponId }] },
    [
      {
        productId: `p${unique()}`,
        title: "Bag",
        slug: "bag",
        unitPriceMinor: 10000,
        quantity: 1,
        lineTotalMinor: 10000,
        compareAtMinor: null,
        onSale: false,
        availability: "in_stock",
        kind: "PHYSICAL",
      },
    ] as never,
    "EUR" as never,
  );
  return result.discountMinor;
}

async function makeCoupon(
  cookie: string,
  over: Record<string, unknown> = {},
): Promise<{ id: string; code: string; rulebookId: string }> {
  const code = `C${unique()}`.toUpperCase();
  const res = await post("/admin/coupons", cookie, { code, rules: PERCENT_10, ...over });
  expect(res.statusCode, `fixture create failed: ${res.body.slice(0, 200)}`).toBe(201);
  const created = res.json().coupon as { id: string; code: string };
  const row = await prisma.coupon.findUniqueOrThrow({ where: { id: created.id } });
  return { id: created.id, code: created.code, rulebookId: row.rulebookId };
}

// ---------------------------------------------------------------------------
// GET /admin/coupons/
// ---------------------------------------------------------------------------

describe("GET /admin/coupons/ — the code list an operator works from", () => {
  it("S1 200 — two codes, both rows complete, and a total that matches", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await makeCoupon(admin.cookie, { description: "ten off" });
    await makeCoupon(admin.cookie, { isActive: false });

    const res = await get("/admin/coupons", admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { coupons: Record<string, unknown>[]; total: number };
    expect(body.total).toBe(2);
    expect(body.coupons).toHaveLength(2);
    // Every field the panel renders a row from, on a real row rather than on
    // the first one that happens to be there.
    expect(Object.keys(body.coupons[0]!).sort()).toEqual(
      [
        "code",
        "createdAt",
        "description",
        "id",
        "isActive",
        "rules",
        // Both added by #830, and the second is the one that matters: with a
        // published version, `rules` beside it is a retained column that
        // decides nothing, and nothing else in this payload says so.
        "rulebookId",
        "rulebookPublishedVersionId",
        "timesUsed",
        "updatedAt",
      ].sort(),
    );
  });

  it("S2 200 — the empty set is a page, not a 404", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await get("/admin/coupons", admin.cookie);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ coupons: [], total: 0, page: 1 });
  });

  it("S3 — pagination bounds: page 0 and an oversized pageSize are refused, past the end is empty", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    await makeCoupon(admin.cookie);

    // Refused rather than clamped — a silent clamp is how a caller asking for
    // 10,000 rows gets 100 and believes it saw everything.
    expectValidationError(await get("/admin/coupons?page=0", admin.cookie));
    expectValidationError(await get("/admin/coupons?pageSize=101", admin.cookie));
    expectValidationError(await get("/admin/coupons?pageSize=0", admin.cookie));

    const past = await get("/admin/coupons?page=9&pageSize=20", admin.cookie);
    expect(past.statusCode).toBe(200);
    // The page is empty and the TOTAL still tells the truth, so the panel can
    // show "page 9 of 1" rather than "there are no coupons".
    expect(past.json()).toMatchObject({ coupons: [], total: 1 });
  });

  it("S4 — an unknown query parameter is a 400, never a silent full-table read", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    // `additionalProperties: false` on the querystring is the guard. `limit` is
    // the plausible wrong spelling of `pageSize`, which is why it is the one used.
    expectValidationError(await get("/admin/coupons?limit=1000", admin.cookie));
    expectValidationError(await get("/admin/coupons?sort=id", admin.cookie));
  });

  it("S5 — the sort allow-list orders by a column, and reversing it reverses the page", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const a = await makeCoupon(admin.cookie, { code: "AAA" });
    const b = await makeCoupon(admin.cookie, { code: "ZZZ" });

    const asc = await get("/admin/coupons?sort=code", admin.cookie);
    const desc = await get("/admin/coupons?sort=-code", admin.cookie);
    expect(asc.json().coupons.map((c: { code: string }) => c.code)).toEqual([a.code, b.code]);
    expect(desc.json().coupons.map((c: { code: string }) => c.code)).toEqual([b.code, a.code]);
  });

  it("S6 — a date filter narrows the ROWS and the TOTAL together (#531's shape)", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const old = await makeCoupon(admin.cookie);
    await makeCoupon(admin.cookie);
    await prisma.coupon.update({
      where: { id: old.id },
      data: { createdAt: new Date("2020-01-01T00:00:00.000Z") },
    });

    const res = await get("/admin/coupons?createdFrom=2021-01-01", admin.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { coupons: unknown[]; total: number };
    // A count over a different population than the rows is the leak #531 fixed
    // for settings: the page looks right and the total gives away what was hidden.
    expect(body.coupons).toHaveLength(1);
    expect(body.total).toBe(1);
  });

  it("S8 200 — `rulebookId` lists the codes of one promotion, and counts them (#222)", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const mine = await makeCoupon(admin.cookie);
    await makeCoupon(admin.cookie);
    const { rulebookId } = await prisma.coupon.findUniqueOrThrow({ where: { id: mine.id } });

    const body = (await get(`/admin/coupons?rulebookId=${rulebookId}`, admin.cookie)).json();
    expect(body.coupons.map((one: { id: string }) => one.id)).toEqual([mine.id]);
    expect(body.total).toBe(1);

    // Another shop's promotion: its codes stay its own, by the same narrowing.
    const other = await prisma.organization.create({
      data: { key: `other-${unique()}`, name: "Other" },
    });
    await prisma.couponRulebook.create({
      data: {
        id: "rb_elsewhere",
        organizationId: other.id,
        name: "Theirs",
        coupons: {
          create: { code: `X${unique()}`.toUpperCase(), rules: [], organizationId: other.id },
        },
      },
    });
    const theirs = (await get("/admin/coupons?rulebookId=rb_elsewhere", admin.cookie)).json();
    expect(theirs).toMatchObject({ coupons: [], total: 0 });
  });

  it("S7 401 then 403 — no cookie, a garbage token, a customer, and an admin without the capability", async () => {
    expectError(await get("/admin/coupons"), 401);
    expectError(await get("/admin/coupons", "access_token=not-a-jwt"), 401);
    const customer = await asUser(app);
    expectError(await get("/admin/coupons", customer.cookie), 403);
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await get("/admin/coupons", weak.cookie), 403);
  });
});

// ---------------------------------------------------------------------------
// POST /admin/coupons/
// ---------------------------------------------------------------------------

describe("POST /admin/coupons/ — authoring a code", () => {
  it("S1 201 — a percentage code: upper-cased, persisted, and given a rulebook of its own", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post("/admin/coupons", admin.cookie, {
      code: "spring10",
      description: "10% off",
      rules: PERCENT_10,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().coupon.code).toBe("SPRING10");

    const row = await expectPersisted<{ rulebookId: string; organizationId: string }>(
      "coupon",
      { code: "SPRING10" },
      { description: "10% off", isActive: true, timesUsed: 0, rules: PERCENT_10 },
    );
    // `Coupon.rulebookId` is NOT NULL, so a create that did not mint one would
    // have failed at the database rather than produced a coupon nothing backs.
    // Asserting the row EXISTS is the part that proves the transaction did both.
    await expectPersisted("couponRulebook", { id: row.rulebookId }, { draftRules: PERCENT_10 });
  });

  it("S2 201 — a second, differently-shaped code: a gate plus a cap, and defaults applied", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const rules = [
      { type: "MIN_TOTAL", config: { cents: 5000 } },
      { type: "FIXED", config: { cents: 1000 } },
    ];
    // `isActive` and `description` omitted on purpose — the defaults are part
    // of the contract and a golden payload that always sets everything never
    // exercises them.
    const res = await post("/admin/coupons", admin.cookie, { code: "TENOFF", rules });
    expect(res.statusCode).toBe(201);
    expect(res.json().coupon).toMatchObject({ isActive: true, description: null, timesUsed: 0 });
    await expectPersisted("coupon", { code: "TENOFF" }, { isActive: true, rules });
  });

  it("S3 400 — a malformed request names the offending field in `details.fields`", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    // Schema-level (AJV) refusals are 400 REQUEST_VALIDATION and carry
    // `details.fields`, which is what the panel renders inline errors from.
    expectValidationError(await post("/admin/coupons", admin.cookie, { rules: [] }), "code");
    expectValidationError(
      await post("/admin/coupons", admin.cookie, { code: "", rules: [] }),
      "code",
    );
    expectValidationError(
      await post("/admin/coupons", admin.cookie, { code: "X", rules: [], surprise: 1 }),
    );
  });

  it("S4 400 — an unknown rule TYPE is refused, and the message says which index", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post("/admin/coupons", admin.cookie, {
      code: "BADTYPE",
      rules: [
        { type: "PERCENTAGE", config: { percent: 10 } },
        { type: "NOPE", config: {} },
      ],
    });
    // 🔴 A registry refusal is 400 BAD_REQUEST with a bare message — NOT
    // REQUEST_VALIDATION, and it carries no `details.fields`. So the panel
    // cannot mark the offending rule; it can only show the sentence. Recorded
    // on #828, which is the issue that would fix the whole class.
    const envelope = expectError(res, 400, "BAD_REQUEST");
    expect(String(envelope.message)).toBe("Rule 2: there is no rule of the type “NOPE”.");
    await expectRowCount("coupon", { code: "BADTYPE" }, 0);
  });

  it("S5 400 — a rule config the handler DOES validate is refused, and nothing is written", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    // The three handlers that actually declare a `validate`. Everything else in
    // the registry is #828.
    for (const rules of [
      [{ type: "PERCENTAGE", config: { percent: 200 } }],
      [{ type: "CUSTOMER_ALLOWLIST", config: { userIds: [] } }],
      [{ type: "SHIP_TO_DIVISION", config: { divisionIds: [] } }],
    ]) {
      const res = await post("/admin/coupons", admin.cookie, { code: `V${unique()}`, rules });
      expectError(res, 400, "BAD_REQUEST");
    }
    await expectRowCount("coupon", {}, 0);
  });

  it("S6 409 — a duplicate code, and the collision is case-INSENSITIVE", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    expect(
      (await post("/admin/coupons", admin.cookie, { code: "DUP", rules: [] })).statusCode,
    ).toBe(201);

    expectError(await post("/admin/coupons", admin.cookie, { code: "DUP", rules: [] }), 409);
    // The sharp one: codes are stored upper-cased, so "dup" is the SAME code.
    // A 201 here would mint a second row the unique index cannot distinguish.
    expectError(await post("/admin/coupons", admin.cookie, { code: "dup", rules: [] }), 409);
    expectError(await post("/admin/coupons", admin.cookie, { code: "  DuP  ", rules: [] }), 409);
    await expectRowCount("coupon", { code: "DUP" }, 1);
  });

  it("S7 — a double-submit of one payload leaves exactly one row", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const payload = { code: "DOUBLE", rules: PERCENT_10 };
    const [a, b] = await Promise.all([
      post("/admin/coupons", admin.cookie, payload),
      post("/admin/coupons", admin.cookie, payload),
    ]);
    // One of the two must lose. Which one is not the contract; that exactly one
    // row exists is. The unique index on `code` is what makes this hold under
    // concurrency, and it is the guard #829 shows the redemption caps lack.
    //
    // 🔴 This is also the POSITIVE CONTROL for #842. It is green because
    // `createCouponForAdmin` catches the unique violation and maps it
    // (`isUniqueViolation` → `ConflictError`); the campaign create, which does
    // not, answers 500 under the identical race. Three siblings are missing a
    // guard that already exists here, which is why #842 is one issue and not a
    // request for a new mechanism.
    expect([a.statusCode, b.statusCode].sort()).toEqual([201, 409]);
    await expectRowCount("coupon", { code: "DOUBLE" }, 1);
  });

  it("S8 — unicode and RTL survive the round trip byte for byte", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const description = "تخفیف ویژه نوروز — ۱۰٪";
    const res = await post("/admin/coupons", admin.cookie, {
      code: "NOWRUZ",
      description,
      rules: PERCENT_10,
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().coupon.description).toBe(description);
    await expectPersisted("coupon", { code: "NOWRUZ" }, { description });
  });

  it("S9 — the maximum-length code and description are accepted; one character more is not", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const code = "A".repeat(64);
    const description = "d".repeat(500);
    expect(
      (await post("/admin/coupons", admin.cookie, { code, description, rules: [] })).statusCode,
    ).toBe(201);
    await expectPersisted("coupon", { code }, { description });

    expectValidationError(
      await post("/admin/coupons", admin.cookie, { code: "B".repeat(65), rules: [] }),
      "code",
    );
    expectValidationError(
      await post("/admin/coupons", admin.cookie, {
        code: "OK",
        description: "d".repeat(501),
        rules: [],
      }),
      "description",
    );
  });

  it("S10 — the write is audited with the actor and the new row", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    const rows = await prisma.auditLog.findMany({ where: { action: "coupon.create" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: admin.id,
      targetId: created.id,
      targetType: "coupon",
    });
  });

  it("S11 401 then 403 — and nothing is written on either refusal", async () => {
    expectError(
      await app.inject({
        method: "POST",
        url: "/admin/coupons",
        payload: { code: "NO", rules: [] },
      }),
      401,
    );
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await post("/admin/coupons", weak.cookie, { code: "NO", rules: [] }), 403);
    await expectRowCount("coupon", {}, 0);
  });

  it("S12 — no credential material in the response", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post("/admin/coupons", admin.cookie, { code: "PII", rules: PERCENT_10 });
    expectNoPii(res.json());
  });

  // -- 🔴 #826 --------------------------------------------------------------

  it("S13 🔴 201 — a coupon created by a non-root organisation belongs to THAT organisation (#826)", async () => {
    // #826, CLOSED and now pinned. It used to return 201 and write
    // `organization_id = org_root`, after which the creator got a 404 on the id
    // they were just handed, the root organisation gained an editable discount
    // code it did not author, and the global `code` was consumed. The repair
    // landed; this skip did not come off with it (W7.13's sweep).
    // See issue #826
    const other = await prisma.organization.create({
      data: { key: `org${unique()}`, name: "Other shop" },
    });
    const role = await prisma.role.create({
      data: { key: `r_${unique()}`, name: "Coupon manager", level: 30 },
    });
    await prisma.roleCapability.create({ data: { roleId: role.id, capability: "coupons:manage" } });
    const user = await prisma.user.create({
      data: { email: `x${unique()}@other.test`, role: "ADMIN" },
    });
    await prisma.membership.create({
      data: { userId: user.id, organizationId: other.id, status: "ACTIVE", roleId: role.id },
    });
    await invalidateUser(user.id);
    const headers = {
      cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
      "x-organization": other.key,
    };

    const res = await app.inject({
      method: "POST",
      url: "/admin/coupons",
      headers,
      payload: { code: "XORG", rules: PERCENT_10 },
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().coupon.id as string;

    await expectPersisted("coupon", { id }, { organizationId: other.id });
    // The property that actually matters to the operator: what you create, you
    // can then read.
    expect(
      (await app.inject({ method: "GET", url: `/admin/coupons/${id}`, headers })).statusCode,
    ).toBe(200);
    expect((await app.inject({ method: "GET", url: "/admin/coupons", headers })).json().total).toBe(
      1,
    );
  });

  // -- 🔴 #828 --------------------------------------------------------------

  it("S14 400 — a USAGE_LIMIT that cannot be honoured is refused at write time (#828)", async () => {
    // Each of these used to be a 201 and a coupon whose cap silently did not
    // exist: `readInt` returns null for a string or a typoed key, and the gate
    // reads null as "not configured". The typoed key is the one a per-key type
    // check alone would still miss, which is why the spec refuses unknown keys
    // before it looks at any value.
    const admin = await asAdmin(app, ["coupons:manage"]);
    for (const config of [
      { maxTotal: "5" },
      { maxTotall: 5 },
      { maxTotal: -3 },
      { maxPerCustomer: "1" },
    ]) {
      const res = await post("/admin/coupons", admin.cookie, {
        code: `U${unique()}`,
        rules: [{ type: "USAGE_LIMIT", config }],
      });
      expectError(res, 400, "BAD_REQUEST");
    }
    await expectRowCount("coupon", {}, 0);
  });

  it("S15 400 — a rule config that would WIDEN the discount is refused at write time (#828)", async () => {
    // The two that cost money in the customer's favour:
    //   SCOPE with a string instead of an array → `hasInclude` was false, so a
    //     code meant for one product discounted the whole cart.
    //   TIERED above 100% → `PERCENTAGE` refused it, `TIERED` did not.
    const admin = await asAdmin(app, ["coupons:manage"]);
    for (const rules of [
      [{ type: "SCOPE", config: { includeProducts: "p1" } }, ...PERCENT_10],
      [{ type: "TIERED", config: { tiers: [{ minCents: 100, percent: 500 }] } }],
      [{ type: "CURRENCY", config: { in: "EUR" } }],
      [{ type: "COUNTRY", config: { in: "IT" } }],
      [{ type: "CUSTOMER_GROUP", config: { in: "wholesale" } }],
    ]) {
      const res = await post("/admin/coupons", admin.cookie, { code: `W${unique()}`, rules });
      expectError(res, 400, "BAD_REQUEST");
    }
    await expectRowCount("coupon", {}, 0);
  });

  it("S16 400 — an inverted WINDOW is refused, as POST /admin/campaigns already refuses one (#828)", async () => {
    // The two promotion mechanisms used to disagree about the same rule: a
    // campaign whose end precedes its start is `campaign.window_inverted`, and
    // a coupon carrying the same contradiction was a 201 that could never apply.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const res = await post("/admin/coupons", admin.cookie, {
      code: "INVERTED",
      rules: [{ type: "WINDOW", config: { startsAt: "2030-01-01", endsAt: "2020-01-01" } }],
    });
    expectError(res, 400, "BAD_REQUEST");
  });
});

// ---------------------------------------------------------------------------
// GET /admin/coupons/{id}
// ---------------------------------------------------------------------------

describe("GET /admin/coupons/{id} — one code", () => {
  it("S1 200 — every authored field comes back, including the nested rule config", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const rules = [
      { type: "MIN_TOTAL", config: { cents: 5000 } },
      { type: "PERCENTAGE", config: { percent: 25 } },
    ];
    const created = await makeCoupon(admin.cookie, { rules, description: "big spenders" });

    const res = await get(`/admin/coupons/${created.id}`, admin.cookie);
    expect(res.statusCode).toBe(200);
    // The nested config is where a mapper drops a field silently — the top-level
    // shape would look right either way.
    expect(res.json().coupon).toMatchObject({
      code: created.code,
      description: "big spenders",
      rules,
    });
  });

  it("S2 200 — a coupon carrying no rules at all reads back as an empty array, not null", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, { rules: [] });
    expect((await get(`/admin/coupons/${created.id}`, admin.cookie)).json().coupon.rules).toEqual(
      [],
    );
  });

  it("S3 404 — an id that never existed, and one that was deleted, are the SAME refusal", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    await del(`/admin/coupons/${created.id}`, admin.cookie);

    const never = await get(`/admin/coupons/${MISSING_ID}`, admin.cookie);
    const deleted = await get(`/admin/coupons/${created.id}`, admin.cookie);
    expectError(never, 404);
    expectError(deleted, 404);
    // Byte for byte: a refusal that differs would tell an outsider which ids
    // once existed.
    expect(deleted.json()).toEqual(never.json());
  });

  it("S4 401 then 403", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    expectError(await get(`/admin/coupons/${created.id}`), 401);
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await get(`/admin/coupons/${created.id}`, weak.cookie), 403);
  });

  it("S5 — the response says which rulebook decides the discount, and carries no PII", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    const body = (await get(`/admin/coupons/${created.id}`, admin.cookie)).json().coupon;
    expectNoPii(body);
    /*
     * This asserted `not.toContain("rulebookId")` and said so deliberately: the
     * absence was the second half of #830, and the note predicted this line
     * would be what failed when it was fixed. It did.
     *
     * The id is not a leak — it names a row in the operator's own instance, on
     * a surface that already requires `coupons:manage` — and without it a 409
     * telling them to edit the rulebook names a thing this API never mentions.
     */
    expect(body.rulebookId).toBe(created.rulebookId);
    expect(body.rulebookPublishedVersionId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// PATCH /admin/coupons/{id}
// ---------------------------------------------------------------------------

describe("PATCH /admin/coupons/{id} — changing a live promotion", () => {
  it("S1 200 — a partial update changes only what it names", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, { description: "original" });

    const res = await patch(`/admin/coupons/${created.id}`, admin.cookie, { isActive: false });
    expect(res.statusCode).toBe(200);
    expect(res.json().coupon).toMatchObject({ isActive: false, description: "original" });
    // The round trip is the point: an update that answered 200 and wrote
    // nothing, or wrote the wrong column, passes a status assertion.
    await expectPersisted(
      "coupon",
      { id: created.id },
      { isActive: false, description: "original", code: created.code, rules: PERCENT_10 },
    );
  });

  it("S2 200 — a renamed code is upper-cased and trimmed on the way in", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    const res = await patch(`/admin/coupons/${created.id}`, admin.cookie, { code: "  renamed  " });
    expect(res.statusCode).toBe(200);
    expect(res.json().coupon.code).toBe("RENAMED");
    await expectPersisted("coupon", { id: created.id }, { code: "RENAMED" });
    // And the old code stops resolving, which is what makes a rename a rename
    // rather than an alias.
    await expectRowCount("coupon", { code: created.code }, 0);
  });

  it("S3 200 — description and rules can be cleared to their empty forms", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, { description: "temporary" });
    const res = await patch(`/admin/coupons/${created.id}`, admin.cookie, {
      description: null,
      rules: [],
    });
    expect(res.statusCode).toBe(200);
    await expectPersisted("coupon", { id: created.id }, { description: null, rules: [] });
  });

  it("S4 409 — renaming onto another coupon's code, case-insensitively", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const taken = await makeCoupon(admin.cookie, { code: "TAKEN" });
    const mine = await makeCoupon(admin.cookie);

    expectError(await patch(`/admin/coupons/${mine.id}`, admin.cookie, { code: "TAKEN" }), 409);
    expectError(await patch(`/admin/coupons/${mine.id}`, admin.cookie, { code: "taken" }), 409);
    // Neither row moved.
    await expectPersisted("coupon", { id: mine.id }, { code: mine.code });
    await expectPersisted("coupon", { id: taken.id }, { code: "TAKEN" });
  });

  it("S5 400 — a bad rule is refused and the stored rules are untouched", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    expectError(
      await patch(`/admin/coupons/${created.id}`, admin.cookie, {
        rules: [{ type: "PERCENTAGE", config: { percent: 200 } }],
      }),
      400,
      "BAD_REQUEST",
    );
    expectValidationError(
      await patch(`/admin/coupons/${created.id}`, admin.cookie, { code: "" }),
      "code",
    );
    await expectPersisted("coupon", { id: created.id }, { rules: PERCENT_10, code: created.code });
  });

  it("S6 404 — an id that matches nothing, before any validation of the body", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    // The order matters: a 400 here would tell a caller their body was the
    // problem for a coupon they may not see.
    expectError(
      await patch(`/admin/coupons/${MISSING_ID}`, admin.cookie, { isActive: false }),
      404,
    );
    expectError(
      await patch(`/admin/coupons/${MISSING_ID}`, admin.cookie, {
        rules: [{ type: "NOPE", config: {} }],
      }),
      404,
    );
  });

  it("S7 401 then 403 — and the row is unchanged after both", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    expectError(
      await app.inject({
        method: "PATCH",
        url: `/admin/coupons/${created.id}`,
        payload: { isActive: false },
      }),
      401,
    );
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await patch(`/admin/coupons/${created.id}`, weak.cookie, { isActive: false }), 403);
    await expectPersisted("coupon", { id: created.id }, { isActive: true });
  });

  it("S8 — the update is audited", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    await patch(`/admin/coupons/${created.id}`, admin.cookie, { isActive: false });
    const rows = await prisma.auditLog.findMany({ where: { action: "coupon.update" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: admin.id, targetId: created.id });
  });

  // -- issue AC 4 -----------------------------------------------------------

  it("S9 — editing a coupon does not move the discount already snapshotted on a placed order", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, {
      rules: [{ type: "PERCENTAGE", config: { percent: 50 } }],
    });
    const order = await prisma.order.create({
      data: {
        orderNumber: `T3046-${unique()}`,
        email: "buyer@example.test",
        subtotalCents: 10000,
        discountCents: 5000,
        totalCents: 5000,
        netCents: 5000,
        vatCents: 0,
        couponCode: created.code,
        paymentStatus: "PAID",
      },
    });
    await prisma.orderCoupon.create({ data: { orderId: order.id, couponId: created.id } });

    // Halve the promotion and rename the code underneath the settled order.
    expect(
      (
        await patch(`/admin/coupons/${created.id}`, admin.cookie, {
          rules: [{ type: "PERCENTAGE", config: { percent: 5 } }],
          code: "MOVED",
        })
      ).statusCode,
    ).toBe(200);

    // The money is a column on the order, so it cannot follow the coupon. The
    // `couponCode` string is a snapshot too — deliberately NOT a foreign key —
    // so the order still says which code was used, under the name it had.
    await expectPersisted(
      "order",
      { id: order.id },
      { discountCents: 5000, totalCents: 5000, couponCode: created.code },
    );
  });

  it("S10 — deleting the coupon afterwards still leaves the order's discount and its redemption line", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    const order = await prisma.order.create({
      data: {
        orderNumber: `T3046-${unique()}`,
        email: "buyer@example.test",
        subtotalCents: 10000,
        discountCents: 1000,
        totalCents: 9000,
        netCents: 9000,
        vatCents: 0,
        couponCode: created.code,
        paymentStatus: "PAID",
      },
    });
    await prisma.orderCoupon.create({ data: { orderId: order.id, couponId: created.id } });

    expect((await del(`/admin/coupons/${created.id}`, admin.cookie)).statusCode).toBe(204);
    // `OrderCoupon.couponId` is deliberately not a foreign key, so the
    // redemption line outlives the coupon rather than cascading away with it.
    await expectPersisted(
      "order",
      { id: order.id },
      { discountCents: 1000, couponCode: created.code },
    );
    await expectRowCount("orderCoupon", { orderId: order.id }, 1);
  });

  // -- 🔴 #830 --------------------------------------------------------------

  it("S11 refuses a `rules` edit the rulebook governs, and names where to go (#830)", async () => {
    /*
     * The reproducing measurement first, because it is what the repair is
     * answerable to: with a published version, `resolveRules` reads the version
     * and NEVER `Coupon.rules`, so the PATCH answered 200, echoed 5%, and every
     * cart stayed discounted 50% — indefinitely, and invisibly from this API.
     *
     * §6.4 decided the refusal over the two alternatives. Editing the draft is
     * kinder and changes what PATCH means without saying so: a draft still needs
     * publishing, so the operator leaves believing the rate has changed. And
     * "answering 200 while echoing a value that decides nothing" is the one
     * option that cannot be right.
     */
    // Both capabilities, minted rather than looked up: publishing is its own
    // permission and NO system role grants it beside `coupons:manage`, so an
    // `asAdmin(app, ["coupons:manage"])` here 403s on the publish and the test
    // goes red without ever reaching the assertion it exists for.
    const admin = await asAdminWithCapability(app, ["coupons:manage", "coupon_publish:manage"]);
    const created = await makeCoupon(admin.cookie, {
      rules: [{ type: "PERCENTAGE", config: { percent: 50 } }],
    });
    expect(
      (await post(`/admin/coupon-rulebooks/${created.rulebookId}/publish`, admin.cookie, {}))
        .statusCode,
      "the publish must succeed, or this test proves nothing about the PATCH",
    ).toBe(201);

    const refused = await patch(`/admin/coupons/${created.id}`, admin.cookie, {
      rules: [{ type: "PERCENTAGE", config: { percent: 5 } }],
    });
    expectError(refused, 409, "CONFLICT");
    // The refusal names the rulebook, because a refusal that sends an operator
    // to an endpoint this API never disclosed is a dead end of its own.
    expect(refused.json().error.details).toEqual({ rulebookId: created.rulebookId });

    // Nothing was written, and the cart still says 50% — the point being that
    // the cart NEVER moved, not that it moved back.
    await expectPersisted(
      "coupon",
      { id: created.id },
      { rules: [{ type: "PERCENTAGE", config: { percent: 50 } }] },
    );
    expect(await discountFor(created.id)).toBe(5000);
  });

  it("S11b still moves the discount when no version governs it (#830)", async () => {
    // The control, and the half that makes S11 a measurement rather than a
    // blanket refusal: without a published version the column IS what the cart
    // reads, and the PATCH has to keep working.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, {
      rules: [{ type: "PERCENTAGE", config: { percent: 50 } }],
    });

    expect(
      (
        await patch(`/admin/coupons/${created.id}`, admin.cookie, {
          rules: [{ type: "PERCENTAGE", config: { percent: 5 } }],
        })
      ).statusCode,
    ).toBe(200);
    expect(await discountFor(created.id)).toBe(500);
  });

  it("🔴 F-486 — an edit of an unpublished code changes its promotion's draft too", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, {
      rules: [{ type: "PERCENTAGE", config: { percent: 50 } }],
    });
    const next = [{ type: "PERCENTAGE", config: { percent: 5 } }];
    expect(
      (await patch(`/admin/coupons/${created.id}`, admin.cookie, { rules: next })).statusCode,
    ).toBe(200);
    const rulebook = await prisma.couponRulebook.findUniqueOrThrow({
      where: { id: created.rulebookId },
    });
    expect(rulebook.draftRules, "a publish now would freeze the old rules").toEqual(next);
  });

  it("S11c tells the two regimes apart from the coupons API alone (#830)", async () => {
    /*
     * AC4. Two coupons with identical DTOs behaved differently and nothing in
     * the payload said why, which is what made this undiagnosable without
     * reading the database. `rulebookPublishedVersionId` is the whole answer:
     * non-null means `rules` beside it is a retained column that decides
     * nothing.
     */
    const admin = await asAdminWithCapability(app, ["coupons:manage", "coupon_publish:manage"]);
    const governed = await makeCoupon(admin.cookie);
    const legacy = await makeCoupon(admin.cookie);
    await post(`/admin/coupon-rulebooks/${governed.rulebookId}/publish`, admin.cookie, {});

    const read = async (id: string) =>
      (await get(`/admin/coupons/${id}`, admin.cookie)).json().coupon as {
        rulebookId: string;
        rulebookPublishedVersionId: string | null;
      };

    expect((await read(governed.id)).rulebookId).toBe(governed.rulebookId);
    expect((await read(governed.id)).rulebookPublishedVersionId).toBeTruthy();
    expect((await read(legacy.id)).rulebookPublishedVersionId).toBeNull();

    // And through the LIST too, which is where an operator is looking when they
    // wonder why one code behaves differently from the one beside it.
    const listed = (await get("/admin/coupons/", admin.cookie)).json().coupons as {
      id: string;
      rulebookPublishedVersionId: string | null;
    }[];
    expect(listed.find((row) => row.id === governed.id)?.rulebookPublishedVersionId).toBeTruthy();
    expect(listed.find((row) => row.id === legacy.id)?.rulebookPublishedVersionId).toBeNull();
  });

  it("S12 400 💰 — an edit whose rule config is mistyped leaves the stored rules where they were (#828)", async () => {
    /*
     * The edit path runs the same registry the create does, so every refusal in
     * the create's S17 is a refusal here. The undeclared key is the one worth
     * asserting on this endpoint: it is how a working cap becomes no cap
     * without the operator touching the value.
     *
     * The status code is the cheap half. The row is the other: a refusal that
     * had already written part of the rules would be worse than the edit.
     */
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie, {
      rules: [{ type: "USAGE_LIMIT", config: { maxTotal: 5 } }],
    });
    const before = await prisma.coupon.findUniqueOrThrow({ where: { id: created.id } });

    const res = await patch(`/admin/coupons/${created.id}`, admin.cookie, {
      rules: [{ type: "USAGE_LIMIT", config: { maxTotall: 5 } }],
    });

    const error = expectError(res, 400, "BAD_REQUEST");
    expect(error.message).toMatch(
      /no setting “maxTotall”. It takes: “Uses in all”, “Uses per customer”, and “Counted across”/,
    );
    expect(error.message).toMatch(/^Rule 1 \(“/);
    const after = await prisma.coupon.findUniqueOrThrow({ where: { id: created.id } });
    expect(after.rules, "a refused edit rewrote the rules anyway").toEqual(before.rules);
  });
});

// ---------------------------------------------------------------------------
// DELETE /admin/coupons/{id}
// ---------------------------------------------------------------------------

describe("DELETE /admin/coupons/{id} — removing a code", () => {
  it("S1 204 — the row is gone for good, and the list loses it", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);

    const res = await del(`/admin/coupons/${created.id}`, admin.cookie);
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe("");
    // A hard delete, not a tombstone — the two are asserted by different
    // helpers on purpose, because confusing them is how a "delete" endpoint
    // ends up tested against the wrong retention behaviour.
    await expectGone("coupon", { id: created.id });
    expect((await get("/admin/coupons", admin.cookie)).json().total).toBe(0);
  });

  it("S2 — the rulebook SURVIVES the coupon it backed", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    await del(`/admin/coupons/${created.id}`, admin.cookie);
    // `Coupon.rulebook` is `Restrict`, so the arrow points the other way: the
    // rulebook cannot be deleted while a code points at it, and deleting the
    // code leaves the promotion behind. An operator who deletes their last code
    // still has the terms.
    await expectPersisted("couponRulebook", { id: created.rulebookId });
  });

  it("S3 404 — a second delete of the same id, and an id that never existed", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    expect((await del(`/admin/coupons/${created.id}`, admin.cookie)).statusCode).toBe(204);
    // Not idempotent, and that is the right way round here: an operator
    // repeating a coupon delete is far more likely to be on the wrong id than
    // to be clicking twice.
    const second = await del(`/admin/coupons/${created.id}`, admin.cookie);
    const never = await del(`/admin/coupons/${MISSING_ID}`, admin.cookie);
    expectError(second, 404);
    expectError(never, 404);
    expect(second.json()).toEqual(never.json());
  });

  it("S4 🔴 — EIGHT concurrent deletes remove one row and answer 404, not 500 (#842)", async () => {
    // Was `it.skip`, and its own comment said why: it passed 8 runs out of 8
    // while the identical shape on campaigns produced `[204, 500]`, so the
    // two-way version would have been green on timing. The read and the delete
    // are one conditional statement now, and eight makes the interleaving the
    // normal case rather than the lucky one.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => del(`/admin/coupons/${created.id}`, admin.cookie)),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 204)).toHaveLength(1);
    expect(codes.filter((c) => c === 404)).toHaveLength(7);
    await expectGone("coupon", { id: created.id });
  });

  it("S4b — the delete's own repository ANSWERS on a vanished row (#842)", async () => {
    // Inverted: it asserted `rejects.toMatchObject({ code: "P2025" })`, the raw
    // error that escaped as a 500.
    //
    // 🔴 And the second argument is the point of the repair, not a detail. The
    // organisation narrowing used to live in the service's pre-check, one
    // statement earlier than the delete; it is in the `where` now, so a delete
    // that forgot it no longer compiles.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    expect(await deleteCoupon(created.id, ROOT_ORGANIZATION_ID)).toBe(true);
    expect(await deleteCoupon(created.id, ROOT_ORGANIZATION_ID)).toBe(false);
  });

  it("S4c 🔴 — a delete aimed at another organisation's coupon removes nothing (#842)", async () => {
    // The narrowing is now structural, so it can be asserted. Before the
    // repair the `where` was `{ id }` alone and only the service's separate
    // read bounded it — a caller reaching the repository directly deleted
    // across the tenancy boundary.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    const stranger = await prisma.organization.create({
      data: { key: `stranger-${unique()}`, name: "Stranger" },
    });
    expect(await deleteCoupon(created.id, stranger.id)).toBe(false);
    await expectPersisted("coupon", { id: created.id }, { id: created.id });
  });

  it("S5 401 then 403 — and the coupon is still there after both", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    expectError(await del(`/admin/coupons/${created.id}`), 401);
    const weak = await asAdminWithout(app, "coupons:manage");
    expectError(await del(`/admin/coupons/${created.id}`, weak.cookie), 403);
    await expectPersisted("coupon", { id: created.id });
  });

  it("S6 — the delete is audited with the id that is no longer readable", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    await del(`/admin/coupons/${created.id}`, admin.cookie);
    const rows = await prisma.auditLog.findMany({ where: { action: "coupon.delete" } });
    // The audit row is the only remaining trace, which is exactly why it has to
    // carry the target id rather than a name that also went.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: admin.id, targetId: created.id });
  });
});

// ---------------------------------------------------------------------------
// Issue AC 1 — the redemption caps an operator authors above
// ---------------------------------------------------------------------------

describe("POST /admin/coupons/ — a mistyped rule is refused, not obeyed (#828)", () => {
  /*
   * 💰 The financial shape of this: a mistyped gate does not fail, it silently
   * REMOVES the restriction. The readers return `null` for a wrong-typed value
   * and every gate treats `null` as "not configured", so each row below was a
   * 201 and a promotion with no cap, no scope, or no window.
   *
   * `{"maxTotal": "5"}` is what an HTML form produces without coercion, and it
   * was an unlimited coupon.
   */
  const REFUSED: [string, Record<string, unknown>, RegExp][] = [
    // The issue's own table.
    ["USAGE_LIMIT", { maxTotal: "5" }, /“Uses in all” must be a whole number/],
    ["USAGE_LIMIT", { maxPerCustomer: "1" }, /“Uses per customer” must be a whole number/],
    ["SCOPE", { includeProducts: "p1" }, /Choose at least one value for “Only these products”/],
    ["MIN_TOTAL", { cents: "5000" }, /“Minimum subtotal” must be a whole number/],
    ["MIN_ITEMS", { count: null }, /“Minimum pieces” must be a whole number/],
    ["PERCENTAGE", { percent: 120 }, /“Percent off” must be a whole number between 0 and 100/],
    ["CURRENCY", { currency: 5 }, /“Currency” must not be empty/],
    ["COUNTRY", { in: "IT" }, /Choose at least one value for “Shipped to these countries”/],
    ["CUSTOMER_ALLOWLIST", {}, /“Customers” is required/],
    ["SHIP_TO_DIVISION", { divisionIds: [] }, /Choose at least one value for “Places”/],
    // AC2 — the row a per-key type check alone would miss: every type check
    // ever written for `maxTotal` passes a payload that never mentions it.
    [
      "USAGE_LIMIT",
      { maxTotall: 5 },
      /no setting “maxTotall”. It takes: “Uses in all”, “Uses per customer”, and “Counted across”/,
    ],
    ["PERCENTAGE", { percent: 10, percentage: 10 }, /no setting “percentage”/],
    ["FREE_SHIPPING", { percent: 10 }, /takes no settings, and “percent” was given/],
    // AC4 — the campaign side has refused this since T29.11 and the coupon side
    // accepted it: two promotion mechanisms disagreeing about one rule.
    [
      "WINDOW",
      { startsAt: "2026-06-01T00:00:00.000Z", endsAt: "2026-01-01T00:00:00.000Z" },
      /The end must come after the start/,
    ],
    ["WINDOW", { startsAt: "not-a-date" }, /“Starts at” must be a date and time/],
    // AC5 — `PERCENTAGE` has always had this bound and `TIERED` had none.
    [
      "TIERED",
      { tiers: [{ minCents: 5000, percent: 120 }] },
      /“Percent off” in row 1 of “Tiers” must be a whole number between 0 and 100/,
    ],
    // A tier `readTiers` would have SKIPPED: it matches and pays out nothing.
    [
      "TIERED",
      { tiers: [{ minCents: 5000, percent: "20" }] },
      /“Percent off” in row 1 of “Tiers” must be a whole number/,
    ],
    [
      "TIERED",
      { tiers: [{ minCents: 5000 }] },
      /row 1 of “Tiers” needs a percentage or an amount off/,
    ],
    // A restriction that restricts nothing is not a restriction.
    ["SCOPE", {}, /Choose at least one product, collection or brand/],
    ["USAGE_LIMIT", { scope: "code" }, /Set the uses in all, the uses per customer, or both/],
    ["BUY_X_GET_Y", { buy: 2, get: 1 }, /“Percent off those pieces” is required/],
    ["GIFT_WITH_PURCHASE", { minCents: 5000 }, /“Gift product” is required/],
    // F-137: well-formed, and nothing would ever put the gift on an order.
    ["GIFT_WITH_PURCHASE", { giftProductId: "p9", minCents: 5000 }, /is not added to the order/],
  ];

  it("S17 400 — every mistyped, misspelled and self-contradicting config (#828)", async () => {
    const admin = await asAdmin(app, ["coupons:manage"]);
    for (const [type, config, message] of REFUSED) {
      const res = await post("/admin/coupons", admin.cookie, {
        code: `C${unique()}`.toUpperCase(),
        rules: [{ type, config }],
      });
      const error = expectError(res, 400, "BAD_REQUEST");
      expect(error.message, `${type} ${JSON.stringify(config)}`).toMatch(message);
      // By key as well, at its place in the body, so a form marks the setting and
      // the sentence is in the reader's language (#222).
      const details = (
        error as {
          details?: { fieldKeys?: Record<string, string>; fields?: Record<string, string> };
        }
      ).details;
      // One wording: the English catalogue says what the message says.
      expect(
        String(error.message).endsWith(Object.values(details?.fields ?? {})[0] ?? "none"),
      ).toBe(true);
      const [field, key] = Object.entries(details?.fieldKeys ?? {})[0] ?? [];
      expect(field, `${type} ${JSON.stringify(config)}`).toMatch(/^rules\[0\]\.config/);
      expect(key, `${type} ${JSON.stringify(config)}`).toMatch(/^coupon\.rule_/);
      // The rule's PLACE is in the message, because a rule list is ordered and
      // "one of your rules is wrong" is not a correctable sentence.
      expect(error.message, `${type} ${JSON.stringify(config)}`).toMatch(/^Rule 1 \(“/);
    }
    expect(await prisma.coupon.count(), "not one of them was written").toBe(0);
  });

  it("S19 — a rule STORED in a broken shape keeps behaving exactly as it did (§6.5)", async () => {
    /*
     * §6.5, asserted rather than described. An instance may hold a
     * `USAGE_LIMIT {"maxTotal": "5"}` written before this validation existed,
     * and three answers were available: refuse at READ time (safe, and it
     * switches off a live promotion without warning), rewrite them (a guess
     * about money), or report and refuse only new writes.
     *
     * The third was taken, so the honest claim is the uncomfortable one: the
     * stored rule still caps nothing, and this drives it through a real
     * evaluation to prove that rather than to wish it away.
     * `npm run audit:coupon-rules` is the migration — it names every stored row
     * the new validation would refuse, and changes none of them.
     */
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await makeCoupon(admin.cookie);
    // Written straight to the database, because the write path is exactly what
    // refuses this now — which is the point.
    await prisma.coupon.update({
      where: { id: created.id },
      data: {
        rules: [
          { type: "PERCENTAGE", config: { percent: 10 } },
          { type: "USAGE_LIMIT", config: { maxTotal: "1" } },
        ],
      },
    });

    // The cap is a string, so `readInt` returns null and the gate reads it as
    // "not configured": the code applies, uncapped, exactly as before.
    expect(await discountFor(created.id)).toBe(1000);

    // And an edit through the API is where the operator meets the refusal.
    const refused = await patch(`/admin/coupons/${created.id}`, admin.cookie, {
      rules: [
        { type: "PERCENTAGE", config: { percent: 10 } },
        { type: "USAGE_LIMIT", config: { maxTotal: "1" } },
      ],
    });
    expect(expectError(refused, 400, "BAD_REQUEST").message).toMatch(
      /Rule 2 .*“Uses in all” must be a whole number/,
    );
  });

  it("S18 201 — the well-formed neighbours of every refused row still pass", async () => {
    // The control, and it is the reason the table above is a measurement: a
    // validator that refused everything would pass every assertion in S12.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const accepted = [
      { type: "USAGE_LIMIT", config: { maxTotal: 5, maxPerCustomer: 1, scope: "rulebook" } },
      { type: "SCOPE", config: { includeProducts: ["p1"], excludeBrands: ["b2"] } },
      { type: "MIN_TOTAL", config: { cents: 5000 } },
      { type: "MIN_ITEMS", config: { count: 2 } },
      { type: "PERCENTAGE", config: { percent: 100 } },
      { type: "CURRENCY", config: { in: ["EUR", "USD"] } },
      { type: "COUNTRY", config: { in: ["IT"], notIn: ["FR"] } },
      { type: "CUSTOMER_ALLOWLIST", config: { userIds: ["u1"] } },
      { type: "SHIP_TO_DIVISION", config: { divisionIds: ["d1"] } },
      { type: "FREE_SHIPPING", config: {} },
      { type: "VIP_ONLY", config: {} },
      { type: "ONE_PER_CUSTOMER", config: {} },
      {
        type: "WINDOW",
        config: { startsAt: "2026-01-01T00:00:00.000Z", endsAt: "2026-06-01T00:00:00.000Z" },
      },
      {
        type: "TIERED",
        config: {
          tiers: [
            { minCents: 5000, percent: 20 },
            { minCents: 10000, cents: 3000 },
          ],
        },
      },
      { type: "BUY_X_GET_Y", config: { buy: 2, get: 1, discountPercent: 100 } },
    ];
    for (const rule of accepted) {
      const res = await post("/admin/coupons", admin.cookie, {
        code: `C${unique()}`.toUpperCase(),
        rules: [rule],
      });
      expect(res.statusCode, `${rule.type}: ${res.body.slice(0, 200)}`).toBe(201);
    }
    expect(await prisma.coupon.count()).toBe(accepted.length);
  });
});

describe("POST /admin/coupons/ — the caps authored here, under concurrency", () => {
  /**
   * One cart's worth of lines. Shaped here rather than inline so the two
   * scenarios below differ only in their interleaving, which is the variable
   * under test.
   */
  const cartLines = () =>
    [
      {
        productId: `p${unique()}`,
        title: "Bag",
        slug: "bag",
        unitPriceMinor: 10000,
        quantity: 1,
        lineTotalMinor: 10000,
        compareAtMinor: null,
        onSale: false,
        availability: "in_stock",
        kind: "PHYSICAL",
      },
    ] as never;

  const evaluate = (couponId: string, userId: string) =>
    resolveCartDiscounts(
      { userId, organizationId: "org_root", coupons: [{ couponId }] },
      cartLines(),
      "EUR" as never,
    );

  /**
   * A redemption, taken the way a checkout takes one (#829, W3.10).
   *
   * 🔴 This used to be `prisma.order.create` alone, and the skipped scenario
   * below said so in advance: *"the settlement here is a direct insert standing
   * in for checkout's, which is where the count and the write have to become
   * one operation. When #829 is fixed, this scenario belongs beside that code
   * and will need rewriting against it."* This is that rewriting. The order and
   * the claim are now one transaction, which is the whole of the fix, and a
   * scenario that kept inserting directly would assert a cap against a budget
   * nobody had taken.
   */
  const settle = (code: string, userId: string, discountMinor: number) =>
    prisma.$transaction(async (tx) => {
      const order = await tx.order.create({
        data: {
          orderNumber: `RACE-${unique()}`,
          email: "buyer@example.test",
          userId,
          subtotalCents: 10000,
          discountCents: discountMinor,
          totalCents: 10000 - discountMinor,
          netCents: 10000,
          vatCents: 0,
          couponCode: code,
          paymentStatus: "PAID",
        },
      });
      await claimCouponRedemption(tx, {
        code,
        rulebookVersionId: null,
        discountMinor: 0,
        orderId: order.id,
        userId,
        organizationId: order.organizationId,
      });
      return order;
    });

  const singleUse = (cookie: string) =>
    makeCoupon(cookie, {
      rules: [
        { type: "USAGE_LIMIT", config: { maxTotal: 1 } },
        { type: "PERCENTAGE", config: { percent: 50 } },
      ],
    });

  it("the cap itself is right — a sequential second redemption is refused", async () => {
    // The half that DOES hold, asserted first and on purpose. Without it, the
    // skipped scenario below reads as "usage limits do not work", and a reader
    // would go looking for the bug in the gate rather than around it.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await singleUse(admin.cookie);
    const [one, two] = await Promise.all([asUser(app), asUser(app)]);

    const first = await evaluate(created.id, one.id);
    expect(first.applied).toHaveLength(1);
    await settle(created.code, one.id, first.discountMinor);

    const second = await evaluate(created.id, two.id);
    expect(second.applied).toHaveLength(0);
    expect(second.dropped[0]?.reasonKey).toBe("coupon.usage_limit_reached");
    await expectRowCount("order", { couponCode: created.code, paymentStatus: "PAID" }, 1);
  });

  it("🔴 EIGHT concurrent redemptions of the LAST use leave exactly one (#829)", async () => {
    // The reproduction, inverted. It was `it.skip` and it asserted the defect;
    // it now asserts the fix, in the same file, against the same cap.
    //
    // 🔴 EIGHT, not two. Two concurrent requests is not a reproduction of a
    // race — measured in this wave, two produce one overlapping pair, and a
    // reproduction that needs luck reports the defect as fixed most of the
    // time. The old version worked around that by FORCING the interleaving
    // (both evaluations before either settlement), which was honest and could
    // only ever exercise the gate. What closes #829 is the claim, and a claim
    // can only be exercised by real contention.
    //
    // The property asserted is the invariant, not an ordering: exactly one row,
    // whoever got it.
    const admin = await asAdmin(app, ["coupons:manage"]);
    const created = await singleUse(admin.cookie);
    const buyers = await Promise.all(Array.from({ length: 8 }, () => asUser(app)));

    // Every buyer is quoted the discount first, all eight against a budget of
    // one — which is the stale read the gate cannot help with, and exactly the
    // state the claim has to survive.
    const quotes = await Promise.all(buyers.map((buyer) => evaluate(created.id, buyer.id)));
    expect(
      quotes.filter((quote) => quote.applied.length > 0),
      "all eight must be QUOTED the discount, or the race is not being run",
    ).toHaveLength(8);

    const outcomes = await Promise.allSettled(
      buyers.map((buyer, i) => settle(created.code, buyer.id, quotes[i]!.discountMinor)),
    );
    const won = outcomes.filter((o) => o.status === "fulfilled");
    const lost = outcomes.filter((o) => o.status === "rejected");

    expect(won, "exactly one of eight concurrent redemptions may be admitted").toHaveLength(1);
    expect(lost).toHaveLength(7);
    for (const loser of lost) {
      expect((loser as PromiseRejectedResult).reason).toMatchObject({
        messageKey: "coupon.usage_limit_reached",
      });
    }
    // And the ledger agrees, which is the thing the caps actually count. The
    // order count follows from it because the claim rolls its order back.
    expect(await prisma.couponRedemption.count({ where: { coupon: { code: created.code } } })).toBe(
      1,
    );
    await expectRowCount("order", { couponCode: created.code, paymentStatus: "PAID" }, 1);
  });
});
