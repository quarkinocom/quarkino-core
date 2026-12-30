import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability } = await import("../../helpers/actors.js");
const { snapshotDatabase, snapshotDiff } = await import("../../helpers/db-snapshot.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");

/**
 * The coupon-rulebook surface (M55 T55.4c, #555) — T30.140.
 *
 * ## The three things only an endpoint test can say
 *
 * **The permission split is real.** Drafting and publishing are different
 * amounts of trust, and the whole design rests on an operator being able to do
 * the first without the second. That is a 200 and a 403 from the same account,
 * and no service-level test can assert it.
 *
 * **The preview writes nothing.** Asserted with a whole-database fingerprint
 * rather than a row count over the coupon tables, because the failure mode is a
 * write somewhere nobody thought to look — an audit row, a cache, a trigger.
 *
 * **`coupon_publish:manage` can actually be held.** A permission no capability
 * expands to is a gate nobody can pass, and it is indistinguishable from one
 * that works until somebody needs to pass it. So the publish case BUILDS an
 * operator holding it and passes the gate.
 */

describe("POST /admin/coupon-rulebooks/{id}/publish — and the rulebook surface around it", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  const uid = () => Math.random().toString(36).slice(2, 10);
  const PERCENT_10 = [{ type: "PERCENTAGE", config: { percent: 10 } }];

  const get = (cookie: string, path: string) =>
    app.inject({ method: "GET", url: path, headers: { cookie } });
  const post = (cookie: string, path: string, body: Record<string, unknown> = {}) =>
    app.inject({ method: "POST", url: path, headers: { cookie }, payload: body });
  const patch = (cookie: string, path: string, body: Record<string, unknown>) =>
    app.inject({ method: "PATCH", url: path, headers: { cookie }, payload: body });

  async function makeRulebook(organizationId = "org_root", draftRules: unknown[] = PERCENT_10) {
    return prisma.couponRulebook.create({
      data: { organizationId, name: `RB-${uid()}`, draftRules: draftRules as never },
    });
  }

  describe("GET /admin/coupon-rulebooks/ — the promotions an operator works from", () => {
    it("200 — two rulebooks, newest first, with the page meta beside them", async () => {
      const admin = await asAdmin(app);
      await makeRulebook();
      await makeRulebook();

      const res = await get(admin.cookie, "/admin/coupon-rulebooks");

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.rulebooks).toHaveLength(2);
      expect([body.total, body.page, body.pageSize]).toEqual([2, 1, 20]);
      // `-createdAt` is the declared default, so the second one is first.
      const times = body.rulebooks.map((r: { createdAt: string }) => Date.parse(r.createdAt));
      expect(times[0]).toBeGreaterThanOrEqual(times[1]);
    });

    it("200 — paged, with the total counting the whole set on every page", async () => {
      const admin = await asAdmin(app);
      for (let i = 0; i < 3; i++) await makeRulebook();

      const first = (await get(admin.cookie, "/admin/coupon-rulebooks?pageSize=2")).json();
      const second = (await get(admin.cookie, "/admin/coupon-rulebooks?page=2&pageSize=2")).json();

      expect([first.rulebooks.length, second.rulebooks.length]).toEqual([2, 1]);
      // A narrowed page beside an unnarrowed count is #531's shape, and here it
      // would also give away how many promotions exist elsewhere.
      expect([first.total, second.total]).toEqual([3, 3]);
    });

    it("200 — an instance with no promotions answers a page, not a 404", async () => {
      const admin = await asAdmin(app);
      expect((await get(admin.cookie, "/admin/coupon-rulebooks")).json()).toMatchObject({
        rulebooks: [],
        total: 0,
      });
    });

    it("200 — sorted by name, and reversing the sort reverses the page", async () => {
      const admin = await asAdmin(app);
      await prisma.couponRulebook.create({
        data: { organizationId: "org_root", name: "Bravo", draftRules: [] as never },
      });
      await prisma.couponRulebook.create({
        data: { organizationId: "org_root", name: "Alpha", draftRules: [] as never },
      });

      const up = (await get(admin.cookie, "/admin/coupon-rulebooks?sort=name")).json();
      const down = (await get(admin.cookie, "/admin/coupon-rulebooks?sort=-name")).json();

      expect(up.rulebooks.map((r: { name: string }) => r.name)).toEqual(["Alpha", "Bravo"]);
      expect(down.rulebooks.map((r: { name: string }) => r.name)).toEqual(["Bravo", "Alpha"]);
    });

    it("400 — the querystring is closed and the page bounds are real", async () => {
      const admin = await asAdmin(app);
      expectError(
        await get(admin.cookie, "/admin/coupon-rulebooks?draft=1"),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await get(admin.cookie, "/admin/coupon-rulebooks?page=0"),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await get(admin.cookie, "/admin/coupon-rulebooks?pageSize=1000"),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("401 then 403 — the session, then coupons.list", async () => {
      const outsider = await asAdminWithCapability(app, ["media:manage"]);
      const guest = await app.inject({ method: "GET", url: "/admin/coupon-rulebooks" });
      expect(guest.statusCode).toBe(401);
      expectError(await get(outsider.cookie, "/admin/coupon-rulebooks"), 403, "FORBIDDEN");
    });
  });

  describe("POST /admin/coupon-rulebooks/ — a promotion, not yet worth anything", () => {
    it("201 — a rulebook with rules and one without, each read back from the row", async () => {
      const admin = await asAdmin(app);

      const furnished = await post(admin.cookie, "/admin/coupon-rulebooks", {
        name: "Spring sale",
        draftRules: PERCENT_10,
      });
      const bare = await post(admin.cookie, "/admin/coupon-rulebooks", { name: "Placeholder" });

      expect([furnished.statusCode, bare.statusCode]).toEqual([201, 201]);
      await expectPersisted(
        "couponRulebook",
        { id: furnished.json().rulebook.id },
        { name: "Spring sale", organizationId: "org_root", publishedVersionId: null },
      );
      // `draftRules` defaults to an empty array rather than null: a promotion
      // with nothing in it yet is a real state, and null would read as
      // unanswered.
      expect(bare.json().rulebook.draftRules).toEqual([]);
      // Nothing is live. Creating a rulebook cannot move money, which is the
      // whole reason drafting and publishing are separate acts.
      expect(await prisma.couponRulebookVersion.count()).toBe(0);
    });

    it("201 🔴 — a draft naming a rule type that does not exist is SAVED (AC4)", async () => {
      const admin = await asAdmin(app);

      const res = await post(admin.cookie, "/admin/coupon-rulebooks", {
        name: "Half-written",
        draftRules: [
          { type: "PERCENTAGE", config: { percent: 5 } },
          { type: "NOT_A_RULE", config: {} },
        ],
      });

      // The body schema checks the SHAPE and deliberately not the vocabulary.
      // An operator must be able to save half-finished work; the refusal comes
      // at publish, which is the only moment it can cost anybody anything.
      expect(res.statusCode).toBe(201);
      expect(res.json().rulebook.draftRules).toHaveLength(2);
    });

    it("400 — a missing name, an undeclared property, and a malformed rule", async () => {
      const admin = await asAdmin(app);
      expectError(
        await post(admin.cookie, "/admin/coupon-rulebooks", { draftRules: [] }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await post(admin.cookie, "/admin/coupon-rulebooks", {
          name: "X",
          publishedVersionId: "v1",
        }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await post(admin.cookie, "/admin/coupon-rulebooks", {
          name: "X",
          draftRules: ["not-an-object"],
        }),
        400,
        "REQUEST_VALIDATION",
      );
      expect(await prisma.couponRulebook.count()).toBe(0);
    });

    it("401 then 403 — the session, then coupons.create", async () => {
      const outsider = await asAdminWithCapability(app, ["media:manage"]);
      const guest = await app.inject({
        method: "POST",
        url: "/admin/coupon-rulebooks",
        payload: { name: "X" },
      });
      expect(guest.statusCode).toBe(401);
      expectError(
        await post(outsider.cookie, "/admin/coupon-rulebooks", { name: "X" }),
        403,
        "FORBIDDEN",
      );
      expect(await prisma.couponRulebook.count()).toBe(0);
    });
  });

  describe("PATCH /admin/coupon-rulebooks/{id} — editing is free, and invisible to every customer", () => {
    it("200 — the name and the draft move independently, and the row proves it", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      const renamed = await patch(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`, {
        name: "Renamed",
      });
      const redrafted = await patch(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`, {
        draftRules: [{ type: "PERCENTAGE", config: { percent: 25 } }],
      });

      expect([renamed.statusCode, redrafted.statusCode]).toEqual([200, 200]);
      // The draft patch must not revert the rename — each field moves alone.
      const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
      expect(row.name).toBe("Renamed");
      expect(row.draftRules).toEqual([{ type: "PERCENTAGE", config: { percent: 25 } }]);
    });

    it("200 🔒 — rewriting the draft leaves the PUBLISHED version exactly as it was (AC1)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const published = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);
      expect(published.statusCode).toBe(201);
      const versionId = published.json().version.id as string;

      await patch(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`, {
        draftRules: [{ type: "PERCENTAGE", config: { percent: 90 } }],
      });

      // The version row is immutable and the pointer has not moved. A code in a
      // customer's hand is still worth 10%, not 90%, and no second act was
      // needed to keep it that way.
      await expectPersisted("couponRulebookVersion", { id: versionId }, { rules: PERCENT_10 });
      const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
      expect(row.publishedVersionId, "a draft edit moved what is live").toBe(versionId);
      expect(await prisma.couponRulebookVersion.count({ where: { rulebookId: rulebook.id } })).toBe(
        1,
      );
    });

    it("400 — an undeclared property, and a name past the cap", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const url = `/admin/coupon-rulebooks/${rulebook.id}`;
      expectError(
        await patch(admin.cookie, url, { publishedVersionId: "v9" }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await patch(admin.cookie, url, { name: "x".repeat(201) }),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("404 — an id that never existed", async () => {
      const admin = await asAdmin(app);
      expectError(
        await patch(admin.cookie, "/admin/coupon-rulebooks/rb_never", { name: "X" }),
        404,
        "NOT_FOUND",
      );
    });
  });

  describe("POST /admin/coupon-rulebooks/{id}/publish — one act that moves every code behind it", () => {
    it("lets a drafter edit and refuses their publish", async () => {
      // `coupons:manage` is what a marketing operator holds. It expands to
      // `coupons.*`, which by construction cannot cover the three-segment
      // `coupons.publish.create`.
      const drafter = await asAdminWithCapability(app, ["coupons:manage"]);
      const rulebook = await makeRulebook();

      const edited = await patch(drafter.cookie, `/admin/coupon-rulebooks/${rulebook.id}`, {
        draftRules: [{ type: "PERCENTAGE", config: { percent: 30 } }],
      });
      expect(edited.statusCode).toBe(200);

      const published = await post(
        drafter.cookie,
        `/admin/coupon-rulebooks/${rulebook.id}/publish`,
      );
      expect(published.statusCode, "a drafter could make a promotion live").toBe(403);
      expect(await prisma.couponRulebookVersion.count({ where: { rulebookId: rulebook.id } })).toBe(
        0,
      );
    });

    it("lets somebody who HOLDS the publish capability through", async () => {
      // Not "the string is in the catalog" — an operator, built, holding it,
      // passing the gate. The two are indistinguishable until this runs.
      const publisher = await asAdminWithCapability(app, [
        "coupons:manage",
        "coupon_publish:manage",
      ]);
      const rulebook = await makeRulebook();

      const published = await post(
        publisher.cookie,
        `/admin/coupon-rulebooks/${rulebook.id}/publish`,
      );
      expect(published.statusCode).toBe(201);
      expect(published.json().version.version).toBe(1);
    });

    it("200 — a published version's frozen audience QUERY reaches the reader (#949)", async () => {
      // 🔴 Found by the hollow-response rule, not by an issue. `query` was
      // declared `{ type: "object" }` with no properties — an object nothing can
      // survive — so the audience a rulebook was published WITH arrived as `{}`
      // on all six operations that serve a version. The frozen audience is the
      // record of who a live promotion applies to; a reviewer reading it saw an
      // empty object and had no way to know the row was fine.
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const version = await prisma.couponRulebookVersion.create({
        data: {
          organizationId: "org_root",
          rulebookId: rulebook.id,
          version: 1,
          rules: PERCENT_10 as never,
          audienceQuery: {
            name: "Lapsed buyers",
            query: { filters: { lastOrderBefore: "2026-01-01" }, sort: "-createdAt" },
          } as never,
        },
      });
      await prisma.couponRulebook.update({
        where: { id: rulebook.id },
        data: { publishedVersionId: version.id },
      });

      // The CONTENTS, not the key: `query: {}` has the key.
      const read = await get(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`);
      expect(read.statusCode, read.body.slice(0, 200)).toBe(200);
      expect(read.json().rulebook.publishedVersion.audience).toEqual({
        name: "Lapsed buyers",
        query: { filters: { lastOrderBefore: "2026-01-01" }, sort: "-createdAt" },
      });

      // And on the list, which is the other five operations' shape.
      const list = await get(admin.cookie, "/admin/coupon-rulebooks");
      const served = (list.json().rulebooks as { id: string; publishedVersion: unknown }[]).find(
        (r) => r.id === rulebook.id,
      );
      expect((served?.publishedVersion as { audience: { query: unknown } }).audience.query).toEqual(
        {
          filters: { lastOrderBefore: "2026-01-01" },
          sort: "-createdAt",
        },
      );
    });

    it("201 — the version row and the pointer, both, in the answer and in the rows", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      const res = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);

      expect(res.statusCode).toBe(201);
      expect(res.json().version).toMatchObject({ version: 1, rules: PERCENT_10 });
      // Both halves, over the specific rows. The version existing is half the
      // act; the pointer naming it is the half that makes a code worth
      // something.
      const versionId = res.json().version.id as string;
      await expectPersisted(
        "couponRulebookVersion",
        { id: versionId },
        { rulebookId: rulebook.id, version: 1, organizationId: "org_root" },
      );
      await expectPersisted(
        "couponRulebook",
        { id: rulebook.id },
        { publishedVersionId: versionId },
      );
    });

    it("201 — a second publish is version 2, and the pointer follows it", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const first = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);

      await patch(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`, {
        draftRules: [{ type: "PERCENTAGE", config: { percent: 20 } }],
      });
      const second = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);

      expect(second.json().version.version).toBe(2);
      // Version 1 is untouched — immutable, and still readable, which is what
      // lets an order placed under it keep explaining its own discount.
      await expectPersisted(
        "couponRulebookVersion",
        { id: first.json().version.id },
        { version: 1, rules: PERCENT_10 },
      );
      const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
      expect(row.publishedVersionId).toBe(second.json().version.id);
    });

    it("400 🔒 — a draft naming an unknown rule type is REFUSED here, naming which one (AC4)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook("org_root", [
        { type: "PERCENTAGE", config: { percent: 5 } },
        { type: "NOT_A_RULE", config: {} },
      ]);

      const res = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);

      // The other half of the create's 201. A draft may be half-written; a
      // version may not, because a version is what a customer's code is worth.
      expect(res.statusCode).toBe(400);
      const message = JSON.stringify(res.json());
      // The PLACE and the TYPE: a draft has many rules and "one of them is
      // wrong" is not an actionable refusal. "Rule 2" rather than a bare "2",
      // which any JSON body contains by accident.
      expect(message).toContain("NOT_A_RULE");
      expect(message, "the refusal does not say WHICH rule is wrong").toContain("Rule 2");
      // And it names the offender rather than the first rule, which is valid.
      expect(message).not.toContain("Rule 1");
      expect(await prisma.couponRulebookVersion.count({ where: { rulebookId: rulebook.id } })).toBe(
        0,
      );
      const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
      expect(row.publishedVersionId, "a refused publish moved the pointer anyway").toBeNull();
    });

    it("400 💰 — a draft whose rule TYPE is real and whose CONFIG is not (#828)", async () => {
      /*
       * The publish gate used to check the vocabulary and, for most types,
       * nothing else — so a draft carrying `USAGE_LIMIT {"maxTotal": "5"}`
       * published cleanly and became a live promotion with no cap. The type is
       * spelled correctly; it is the value that is a string.
       *
       * This is also the one place where #828 reaches an ALREADY STORED draft:
       * §6.5 leaves stored rules alone, and a draft is stored — but publishing
       * it is a new write, and it is the write that decides what a customer's
       * code is worth. `npm run audit:coupon-rules` reads every draft for
       * exactly this reason, so an operator finds it before the publish does.
       */
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook("org_root", [
        { type: "PERCENTAGE", config: { percent: 5 } },
        { type: "USAGE_LIMIT", config: { maxTotal: "5" } },
      ]);

      const res = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);

      expect(res.statusCode).toBe(400);
      const message = JSON.stringify(res.json());
      expect(message, "the refusal does not name the key").toContain("maxTotal");
      expect(message, "the refusal does not say WHICH rule is wrong").toContain("Rule 2");
      expect(await prisma.couponRulebookVersion.count({ where: { rulebookId: rulebook.id } })).toBe(
        0,
      );
      const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: rulebook.id } });
      expect(row.publishedVersionId, "a refused publish moved the pointer anyway").toBeNull();
    });

    it("400 💰 — and an undeclared key, which is how an unlimited coupon gets written (#828)", async () => {
      // `{"maxTotall": 5}` passes every type check ever written for `maxTotal`,
      // because the key being checked is absent and absent is legal. The draft
      // still saves — a half-written draft is the point of a draft — and the
      // publish is where it stops.
      const admin = await asAdmin(app);
      const saved = await post(admin.cookie, "/admin/coupon-rulebooks", {
        name: "Typo",
        draftRules: [{ type: "USAGE_LIMIT", config: { maxTotall: 5 } }],
      });
      expect(saved.statusCode, "the draft itself is still a scratchpad (AC4)").toBe(201);

      const res = await post(
        admin.cookie,
        `/admin/coupon-rulebooks/${saved.json().rulebook.id as string}/publish`,
      );
      expect(res.statusCode).toBe(400);
      expect(JSON.stringify(res.json())).toContain("maxTotall");
    });

    it("404 — an id that never existed", async () => {
      const admin = await asAdmin(app);
      expectError(
        await post(admin.cookie, "/admin/coupon-rulebooks/rb_never/publish"),
        404,
        "NOT_FOUND",
      );
    });

    it("records the publish with the rulebook, the version and the actor (AC10)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      const published = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);
      expect(published.statusCode).toBe(201);

      const entries = await prisma.auditLog.findMany({
        where: { action: "coupon.rulebook_publish" },
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]?.targetId).toBe(rulebook.id);
      expect(entries[0]?.actorId).toBe(admin.id);
      // The NUMBER, not only the row id: "which version did they make live" is
      // the question asked of this entry, and answering it with a cuid means
      // joining a table that may since have been rewritten.
      expect(entries[0]?.metadata).toMatchObject({ version: 1 });
    });
  });

  describe("POST /admin/coupon-rulebooks/{id}/preview — a what-if that touches nothing", () => {
    it("200 🔒 — it evaluates the DRAFT, not whatever is published (AC5)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      // Publish 10%, then draft 50%. The two figures are far enough apart that
      // no arithmetic coincidence can make the wrong source look right.
      expect(
        (await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`)).statusCode,
      ).toBe(201);
      await patch(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`, {
        draftRules: [{ type: "PERCENTAGE", config: { percent: 50 } }],
      });

      const res = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/preview`, {
        currency: "EUR",
        lines: [{ unitPriceMinor: 10_000 }],
      });

      // 50% of €100, the unpublished draft — which is the point of a preview.
      expect(res.statusCode).toBe(200);
      expect(res.json().preview).toMatchObject({ eligible: true, discountMinor: 5_000 });
    });

    it("200 — a second cart shape gives a different figure, so it is really evaluating", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      const small = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/preview`, {
        currency: "EUR",
        lines: [{ unitPriceMinor: 2_000 }],
      });
      const large = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/preview`, {
        currency: "EUR",
        lines: [{ unitPriceMinor: 2_000 }, { unitPriceMinor: 8_000 }],
      });

      // One golden cart would pass against a handler returning a constant.
      expect(small.json().preview.discountMinor).toBe(200);
      expect(large.json().preview.discountMinor).toBe(1_000);
    });

    it("400 — the cart is required and its shape is closed", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const url = `/admin/coupon-rulebooks/${rulebook.id}/preview`;

      expectError(await post(admin.cookie, url, { currency: "EUR" }), 400, "REQUEST_VALIDATION");
      expectError(
        await post(admin.cookie, url, { currency: "EUR", lines: [] }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await post(admin.cookie, url, { currency: "EURO", lines: [{ unitPriceMinor: 1 }] }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await post(admin.cookie, url, {
          currency: "EUR",
          lines: [{ unitPriceMinor: 1, cheat: true }],
        }),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("tells a refusal in the reader's language beside its key, with the figure in it", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook("org_root", [
        { type: "MIN_TOTAL", config: { cents: 5_000 } },
        ...PERCENT_10,
      ]);
      const preview = async (unitPriceMinor: number, locale: string) =>
        (
          await app.inject({
            method: "POST",
            url: `/admin/coupon-rulebooks/${rulebook.id}/preview`,
            headers: { cookie: admin.cookie, "accept-language": locale },
            payload: { currency: "EUR", lines: [{ unitPriceMinor }] },
          })
        ).json().preview;

      const en = await preview(1_000, "en");
      expect(en).toMatchObject({ eligible: false, reasonKey: "coupon.min_subtotal" });
      expect(en.reason).toBe(`Spend at least ${en.reasonParams.amount} to use this code.`);
      const fa = await preview(1_000, "fa");
      expect(fa.reason).toMatch(/[\u0600-\u06FF]/);
      expect(fa.reason).toContain(fa.reasonParams.amount);
      // Nothing is refused, so there is no sentence to show.
      expect(await preview(9_000, "en")).not.toHaveProperty("reason");
    });

    it("does not record a preview — a read is not an act (AC10)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/preview`, {
        currency: "EUR",
        lines: [{ unitPriceMinor: 10_000 }],
      });

      expect(await prisma.auditLog.count()).toBe(0);
    });

    it("writes NOTHING at all when previewing (AC6)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      // The whole database, by row count AND by the transaction id that last
      // wrote each row. A count alone has been defeated twice in this project by
      // an upsert against a row that already existed.
      const before = await snapshotDatabase();
      const preview = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/preview`, {
        currency: "EUR",
        lines: [{ unitPriceMinor: 10_000 }, { unitPriceMinor: 5_000 }],
        customer: { isVip: true, tags: ["vip"] },
        hasPriorOrders: true,
        globalRedemptions: 3,
      });
      const after = await snapshotDatabase();

      expect(preview.statusCode).toBe(200);
      // 10% of €150. The preview must have actually evaluated something —
      // otherwise "it wrote nothing" is a property of a no-op.
      expect(preview.json().preview).toMatchObject({ eligible: true, discountMinor: 1_500 });
      expect(snapshotDiff(before, after), "the preview wrote to the database").toEqual([]);
    });
  });

  describe("🔒 another organisation's rulebook does not exist (AC7 security)", () => {
    it("answers 404 on every endpoint that names one", async () => {
      const admin = await asAdmin(app);
      const stranger = await prisma.organization.create({
        data: { key: `stranger-${uid()}`, name: "Stranger" },
      });
      const theirs = await makeRulebook(stranger.id);

      const responses = [
        await get(admin.cookie, `/admin/coupon-rulebooks/${theirs.id}`),
        await patch(admin.cookie, `/admin/coupon-rulebooks/${theirs.id}`, { name: "Mine now" }),
        await post(admin.cookie, `/admin/coupon-rulebooks/${theirs.id}/publish`),
        await post(admin.cookie, `/admin/coupon-rulebooks/${theirs.id}/preview`, {
          currency: "EUR",
          lines: [{ unitPriceMinor: 100 }],
        }),
      ];

      // The SAME answer a made-up id gives, so no caller learns that an id
      // exists somewhere by getting a different refusal for a real one.
      const invented = await get(admin.cookie, "/admin/coupon-rulebooks/does-not-exist");
      expect(responses.map((r) => r.statusCode)).toEqual([404, 404, 404, 404]);
      expect(invented.statusCode).toBe(404);

      // And nothing was written to theirs on the way past.
      const row = await prisma.couponRulebook.findUniqueOrThrow({ where: { id: theirs.id } });
      expect(row.name).toBe(theirs.name);
      expect(row.publishedVersionId).toBeNull();
    });

    it("keeps another organisation's rulebooks off the list", async () => {
      const admin = await asAdmin(app);
      const stranger = await prisma.organization.create({
        data: { key: `stranger-${uid()}`, name: "Stranger" },
      });
      await makeRulebook(stranger.id);
      await makeRulebook();

      const listed = await get(admin.cookie, "/admin/coupon-rulebooks?pageSize=50");

      expect(listed.json().rulebooks).toHaveLength(1);
      // The TOTAL as well as the page: a narrowed page beside an unnarrowed
      // count gives away how many rows exist elsewhere.
      expect(listed.json().total).toBe(1);
    });
  });

  describe("POST /admin/coupon-rulebooks/{id}/coupons — minting codes behind one rulebook", () => {
    it("400 — an empty batch, a batch past the cap, and an undeclared property", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const url = `/admin/coupon-rulebooks/${rulebook.id}/coupons`;

      expectError(await post(admin.cookie, url, { codes: [] }), 400, "REQUEST_VALIDATION");
      expectError(
        await post(admin.cookie, url, { codes: Array.from({ length: 201 }, (_, i) => `c${i}`) }),
        400,
        "REQUEST_VALIDATION",
      );
      expectError(
        await post(admin.cookie, url, { codes: ["ok"], rulebookId: "somewhere-else" }),
        400,
        "REQUEST_VALIDATION",
      );
      expect(await prisma.coupon.count()).toBe(0);
    });

    it("404 — minting behind a rulebook that never existed", async () => {
      const admin = await asAdmin(app);
      expectError(
        await post(admin.cookie, "/admin/coupon-rulebooks/rb_never/coupons", { codes: ["x"] }),
        404,
        "NOT_FOUND",
      );
      expect(await prisma.coupon.count()).toBe(0);
    });

    it("creates them all and points every one at the rulebook", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      const minted = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/coupons`, {
        codes: ["infl-a", "infl-b", "infl-c"],
        description: "Influencer batch",
      });

      expect(minted.statusCode).toBe(201);
      expect(minted.json().coupons.map((c: { code: string }) => c.code)).toEqual([
        "INFL-A",
        "INFL-B",
        "INFL-C",
      ]);
      expect(await prisma.coupon.count({ where: { rulebookId: rulebook.id } })).toBe(3);
    });

    it("creates none of them when one is taken, and says which", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/coupons`, {
        codes: ["already"],
      });

      const clash = await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/coupons`, {
        codes: ["new-one", "already", "new-two"],
      });

      expect(clash.statusCode).toBe(409);
      expect(clash.json().error.message).toContain("ALREADY");
      expect(await prisma.coupon.count({ where: { rulebookId: rulebook.id } })).toBe(1);
    });

    it("audits each code separately, because each is a code somebody made", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/coupons`, {
        codes: ["one", "two"],
      });

      const entries = await prisma.auditLog.findMany({ where: { action: "coupon.create" } });
      expect(entries).toHaveLength(2);
      expect(entries.every((e) => e.actorId === admin.id)).toBe(true);
    });
  });

  describe("GET /admin/coupon-rulebooks/{id} — the draft, and whatever is live", () => {
    it("200 — the draft, and a published version that is null until there is one", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();

      const before = await get(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`);
      expect(before.statusCode).toBe(200);
      expect(before.json().rulebook.draftRules).toEqual(PERCENT_10);
      // Nothing live yet, and that is a real state rather than an error.
      expect(before.json().rulebook.publishedVersion).toBeNull();

      await post(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}/publish`);
      const after = await get(admin.cookie, `/admin/coupon-rulebooks/${rulebook.id}`);

      // The read is what an operator uses to answer "what is live right now",
      // so the publish has to be visible here and not only in its own response.
      expect(after.json().rulebook.publishedVersion).toMatchObject({
        version: 1,
        rules: PERCENT_10,
      });
    });

    it("200 — says whether publishing would change anything, and who published (#222)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook();
      const path = `/admin/coupon-rulebooks/${rulebook.id}`;
      const read = async () => (await get(admin.cookie, path)).json().rulebook;

      // Nothing is live yet, so everything in the draft is still to be published.
      expect((await read()).hasUnpublishedChanges).toBe(true);

      const published = (await post(admin.cookie, `${path}/publish`)).json();
      expect(published.rulebook.hasUnpublishedChanges).toBe(false);
      expect(published.version.publishedBy).toMatchObject({ id: admin.id, deleted: false });
      const after = await read();
      expect(after.hasUnpublishedChanges).toBe(false);
      expect(after.publishedVersion.publishedBy).toEqual(published.version.publishedBy);
      expect(after.publishedVersion.publishedBy.displayName).not.toBe("");

      // The same rules with their keys written in another order are the same rules.
      const same = [{ config: { percent: 10 }, type: "PERCENTAGE" }];
      expect(
        (await patch(admin.cookie, path, { draftRules: same })).json().rulebook
          .hasUnpublishedChanges,
      ).toBe(false);
      const changed = [{ type: "PERCENTAGE", config: { percent: 20 } }];
      expect(
        (await patch(admin.cookie, path, { draftRules: changed })).json().rulebook
          .hasUnpublishedChanges,
      ).toBe(true);
      const list = (await get(admin.cookie, "/admin/coupon-rulebooks")).json().rulebooks;
      expect(list).toMatchObject([
        { hasUnpublishedChanges: true, publishedVersion: { publishedBy: { id: admin.id } } },
      ]);
    });

    it("200 — an audience whose saved view was edited is an unpublished change (#222)", async () => {
      const admin = await asAdmin(app);
      const rulebook = await makeRulebook("org_root", [{ type: "AUDIENCE", config: {} }]);
      const path = `/admin/coupon-rulebooks/${rulebook.id}`;
      const changes = async () =>
        (await get(admin.cookie, path)).json().rulebook.hasUnpublishedChanges as boolean;
      const view = await prisma.savedView.create({
        data: {
          ownerId: admin.id,
          resource: "users",
          name: "Active",
          query: { status: "ACTIVE" },
        },
      });
      await patch(admin.cookie, path, { audienceViewId: view.id });
      expect((await post(admin.cookie, `${path}/publish`)).statusCode).toBe(201);
      expect(await changes()).toBe(false);

      // A new name asks the same question.
      await prisma.savedView.update({ where: { id: view.id }, data: { name: "Renamed" } });
      expect(await changes()).toBe(false);
      await prisma.savedView.update({
        where: { id: view.id },
        data: { query: { status: "DISABLED" } },
      });
      expect(await changes()).toBe(true);
    });

    it("404 — an id that never existed", async () => {
      const admin = await asAdmin(app);
      expectError(await get(admin.cookie, "/admin/coupon-rulebooks/rb_never"), 404, "NOT_FOUND");
    });

    it("refuses a guest and an admin with no coupon rights", async () => {
      const rulebook = await makeRulebook();
      const guest = await app.inject({
        method: "GET",
        url: `/admin/coupon-rulebooks/${rulebook.id}`,
      });
      expect(guest.statusCode).toBe(401);

      const outsider = await asAdminWithCapability(app, ["media:manage"]);
      const denied = await get(outsider.cookie, `/admin/coupon-rulebooks/${rulebook.id}`);
      expect(denied.statusCode).toBe(403);
    });
  });
});
