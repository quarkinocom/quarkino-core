import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { expectError, expectValidationError } = await import("../../helpers/contract.js");
const { createPlan, createPlanCategory } =
  await import("../../../src/services/membership/plan.service.js");
const { activate } = await import("../../../src/services/membership/subscription.service.js");
const { bustEntitlements } = await import("../../../src/lib/cache/entitlement-cache.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * The public read of a curated collection (M52 T52.6, #717) — T30.181.
 *
 * ## Every test here asks the same forbidden question a different way
 *
 * "How many things are in this rail that you cannot see." A filter that removes
 * the members and leaves the shape of the answer describing them has not
 * refused it: the total answers it as an integer, a gap in the rendered order
 * answers it as a distance, and a 403 on an all-hidden rail answers it as a
 * status code. So AC 2, AC 3 and AC 4 are separate tests rather than extra
 * assertions on one — each is a different currency for the same leak.
 *
 * ## The fixtures INTERLEAVE hidden members
 *
 * Never trailing. A rail whose hidden members are all at the end passes a
 * filter-after-pagination implementation, because the first page is drawn
 * entirely from the visible prefix and looks right. Interleaving is what makes
 * AC 8 able to fail.
 */
describe("public collection read", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    // The reset truncates the content type this file caches, so the cache must
    // die with it — a stale id here fails as a foreign-key violation on the
    // NEXT test, which reads as a fixture problem rather than as this one.
    contentTypeId = "";
    addressCounter += 1;
    testAddress = `10.40.${Math.floor(addressCounter / 250)}.${addressCounter % 250}`;
  });

  /**
   * A fresh remote address per test.
   *
   * The limiter's store is IN MEMORY under `NODE_ENV=test`
   * (`rateLimit.plugin.ts:82` only reaches for Redis outside it), so its
   * counters are untouched by `resetDatabase` and live as long as the app —
   * which `beforeAll` builds once for the whole file. Every read here is
   * tokenless and counts against the `public-unauthenticated` tier keyed by IP,
   * and the paging scenarios alone make more than a dozen requests each.
   *
   * Without this the budget is shared, and the way that fails is the reason it
   * is a helper rather than a comment: a scenario added later spends the last
   * of it and the 429 lands on a scenario nobody touched, looking like flake.
   */
  let testAddress = "";
  let addressCounter = 0;

  const uid = () => Math.random().toString(36).slice(2, 10);

  const read = (key: string, query = "") =>
    app.inject({
      method: "GET",
      url: `/collections/${key}${query}`,
      remoteAddress: testAddress,
    });

  interface Body {
    collection: { key: string; title: string };
    items: {
      ordinal: number;
      memberType: string;
      entry?: { id: string; title: string; slug: string; locale: string };
      term?: { id: string; name: string; slug: string; taxonomyKey: string };
      user?: { id: string; displayName: string; avatarUrl: string | null; deleted: boolean };
    }[];
    total: number;
    page: number;
    pageSize: number;
  }

  let contentTypeId = "";
  async function ensureType() {
    if (!contentTypeId) {
      const type = await prisma.contentType.create({
        data: { key: `ct-${uid()}`, name: "CT", kind: "COLLECTION" },
      });
      contentTypeId = type.id;
    }
    return contentTypeId;
  }

  async function makeEntry(
    opts: {
      published?: boolean;
      deleted?: boolean;
      roleIds?: string[];
      organizationId?: string;
      requires?: string;
    } = {},
  ) {
    return prisma.entry.create({
      data: {
        contentTypeId: await ensureType(),
        title: `Entry ${uid()}`,
        slug: `e-${uid()}`,
        status: opts.published === false ? "DRAFT" : "PUBLISHED",
        ...(opts.published === false ? {} : { publishedAt: new Date() }),
        ...(opts.deleted ? { deletedAt: new Date() } : {}),
        ...(opts.roleIds ? { visibleToRoleIds: opts.roleIds } : {}),
        ...(opts.organizationId ? { organizationId: opts.organizationId } : {}),
        data: opts.requires ? { requires_entitlement: opts.requires } : {},
      },
    });
  }

  async function makeTerm(opts: { active?: boolean; taxonomyActive?: boolean } = {}) {
    const taxonomy = await prisma.taxonomy.create({
      data: { key: `tx-${uid()}`, name: "Tx", isActive: opts.taxonomyActive ?? true },
    });
    return prisma.term.create({
      data: {
        taxonomyId: taxonomy.id,
        name: `Term ${uid()}`,
        slug: `t-${uid()}`,
        isActive: opts.active ?? true,
      },
    });
  }

  async function makeUser(opts: { profile?: "public" | "pending" | "private" | "none" } = {}) {
    const user = await prisma.user.create({ data: { email: `u-${uid()}@x.com` } });
    const mode = opts.profile ?? "public";
    if (mode !== "none") {
      await prisma.publicProfile.create({
        data: {
          userId: user.id,
          handle: `h-${uid()}`,
          displayName: "Curated Person",
          isPublic: mode !== "private",
          profileStatus: mode === "pending" ? "PENDING" : "APPROVED",
        },
      });
    }
    return user;
  }

  /** A collection holding these members, in this order, at contiguous positions. */
  async function rail(members: ({ entryId: string } | { termId: string } | { userId: string })[]) {
    const collection = await prisma.collection.create({
      data: { key: `rail-${uid()}`, title: "The Rail", purpose: "For the storefront" },
    });
    if (members.length > 0) {
      await prisma.collectionItem.createMany({
        data: members.map((member, position) => ({
          collectionId: collection.id,
          position,
          ...member,
        })),
      });
    }
    return collection;
  }

  // --- AC 1 -----------------------------------------------------------------

  describe("AC1 — only the visible members, in their relative order", () => {
    it("returns the two published entries of published/unpublished/published, in order", async () => {
      const first = await makeEntry();
      const hidden = await makeEntry({ published: false });
      const last = await makeEntry();
      const collection = await rail([
        { entryId: first.id },
        { entryId: hidden.id },
        { entryId: last.id },
      ]);

      const res = await read(collection.key);
      expect(res.statusCode).toBe(200);
      const body = res.json() as Body;
      expect(body.items.map((i) => i.entry?.id)).toEqual([first.id, last.id]);
    });

    it("composes the rules that already exist rather than restating one of them", async () => {
      // Four separate reasons an entry is not public, each owned by a different
      // rule elsewhere in the codebase. Asserted together because the failure
      // this guards is composing three of the four.
      const visible = await makeEntry();
      const draft = await makeEntry({ published: false });
      const deleted = await makeEntry({ deleted: true });
      const restricted = await makeEntry({ roleIds: ["role_editors"] });
      const gated = await makeEntry({ requires: "content.read" });
      const collection = await rail([
        { entryId: draft.id },
        { entryId: visible.id },
        { entryId: deleted.id },
        { entryId: restricted.id },
        { entryId: gated.id },
      ]);

      const body = (await read(collection.key)).json() as Body;
      expect(body.items.map((i) => i.entry?.id)).toEqual([visible.id]);
    });

    it("hides a term whose taxonomy is inactive, not only an inactive term", async () => {
      // The pair `taxonomy-read.service.ts` and `search.repository.ts` both
      // apply. Checking only `term.is_active` passes the obvious test and shows
      // every term of a retired vocabulary.
      const live = await makeTerm();
      const inactive = await makeTerm({ active: false });
      const orphaned = await makeTerm({ taxonomyActive: false });
      const collection = await rail([
        { termId: inactive.id },
        { termId: live.id },
        { termId: orphaned.id },
      ]);

      const body = (await read(collection.key)).json() as Body;
      expect(body.items.map((i) => i.term?.id)).toEqual([live.id]);
      expect(body.items[0]?.term?.taxonomyKey).toMatch(/^tx-/);
    });
  });

  // --- AC 2 -----------------------------------------------------------------

  describe("AC2 — 🔒 the total is over the visible set", () => {
    it("reports 2, not 3, for published/unpublished/published", async () => {
      const collection = await rail([
        { entryId: (await makeEntry()).id },
        { entryId: (await makeEntry({ published: false })).id },
        { entryId: (await makeEntry()).id },
      ]);

      const body = (await read(collection.key)).json() as Body;
      expect(body.total).toBe(2);
      // And the stored count really is three, so a total of 2 is a filtered
      // answer rather than a fixture that only ever held two.
      expect(await prisma.collectionItem.count({ where: { collectionId: collection.id } })).toBe(3);
    });

    it("never carries the collection's own member count beside the page", async () => {
      // `itemCount` is the admin shape's field and counts everything. A
      // response carrying both would answer the forbidden question in the same
      // body that refused it.
      const collection = await rail([
        { entryId: (await makeEntry()).id },
        { entryId: (await makeEntry({ published: false })).id },
      ]);
      const body = (await read(collection.key)).json() as Record<string, unknown>;
      expect(body.collection).not.toHaveProperty("itemCount");
      expect(body).not.toHaveProperty("itemCount");
    });
  });

  // --- AC 3 -----------------------------------------------------------------

  describe("AC3 — 🔒 no gap where a hidden member was", () => {
    it("renders contiguous 1-based ordinals and never the stored position", async () => {
      const a = await makeEntry();
      const b = await makeEntry();
      const collection = await rail([
        { entryId: (await makeEntry({ published: false })).id },
        { entryId: a.id },
        { entryId: (await makeEntry({ published: false })).id },
        { entryId: b.id },
      ]);

      const body = (await read(collection.key)).json() as Body;
      expect(body.items.map((i) => i.ordinal)).toEqual([1, 2]);
      // The stored positions are 1 and 3. Exposing them would say "two members
      // were removed from view between these", which is the leak in another
      // form.
      for (const item of body.items) expect(item).not.toHaveProperty("position");
      expect(
        await prisma.collectionItem
          .findMany({ where: { collectionId: collection.id }, orderBy: { position: "asc" } })
          .then((rows) => rows.map((r) => r.position)),
      ).toEqual([0, 1, 2, 3]);
    });

    it("continues the ordinal across pages rather than restarting at 1", async () => {
      const entries = [];
      for (let i = 0; i < 6; i += 1) entries.push(await makeEntry());
      const collection = await rail(entries.map((e) => ({ entryId: e.id })));

      const second = (await read(collection.key, "?page=2&pageSize=2")).json() as Body;
      expect(second.items.map((i) => i.ordinal)).toEqual([3, 4]);
    });
  });

  // --- AC 4 & AC 5 ----------------------------------------------------------

  describe("AC4/AC5 — an all-hidden rail is indistinguishable from an empty one", () => {
    it("answers an all-hidden collection exactly as it answers an empty one", async () => {
      const hidden = await rail([
        { entryId: (await makeEntry({ published: false })).id },
        { entryId: (await makeEntry({ published: false })).id },
      ]);
      const empty = await rail([]);

      const a = await read(hidden.key);
      const b = await read(empty.key);
      expect(a.statusCode).toBe(200);
      expect(b.statusCode).toBe(200);

      // The whole body, minus the key and title, must match — comparing only
      // the status code would miss a non-zero total, which is the way this
      // leaks in practice.
      const shape = (res: { json: () => unknown }) => {
        const body = res.json() as Body;
        return { items: body.items, total: body.total, page: body.page, pageSize: body.pageSize };
      };
      expect(shape(a)).toEqual(shape(b));
      expect(shape(a)).toEqual({ items: [], total: 0, page: 1, pageSize: 20 });
    });

    it("is a 404 only for a key that does not exist", async () => {
      const empty = await rail([]);
      expect((await read(empty.key)).statusCode).toBe(200);
      expect((await read(`missing-${uid()}`)).statusCode).toBe(404);
    });
  });

  // --- AC 6 -----------------------------------------------------------------

  describe("AC6 — 🔒 a user member is the shared public actor and nothing more", () => {
    it("omits a member whose profile is not both public and approved", async () => {
      const shown = await makeUser({ profile: "public" });
      const pending = await makeUser({ profile: "pending" });
      const priv = await makeUser({ profile: "private" });
      const none = await makeUser({ profile: "none" });
      const collection = await rail([
        { userId: pending.id },
        { userId: shown.id },
        { userId: priv.id },
        { userId: none.id },
      ]);

      const body = (await read(collection.key)).json() as Body;
      expect(body.items.map((i) => i.user?.id)).toEqual([shown.id]);
      // Omitted, never rendered as an anonymous placeholder: on a curated rail
      // being listed IS the disclosure, so a fallback name would publish the
      // membership of somebody whose `isPublic` is false.
      expect(body.total).toBe(1);
    });

    it("carries only the shared actor fields — no account data reaches the wire", async () => {
      const user = await makeUser({ profile: "public" });
      const collection = await rail([{ userId: user.id }]);

      const body = (await read(collection.key)).json() as Body;
      expect(Object.keys(body.items[0]?.user ?? {}).sort()).toEqual([
        "avatarUrl",
        "deleted",
        "displayName",
        "id",
      ]);
      // Asserted over the SERIALISED body rather than the parsed member, so a
      // field added anywhere in the payload is caught rather than only one
      // added to this object.
      const raw = (await read(collection.key)).body;
      expect(raw).not.toContain("@x.com");
      expect(raw).not.toContain("firstName");
    });
  });

  // --- AC 7 -----------------------------------------------------------------

  describe("AC7 — 🔒 members never cross organisations", () => {
    it("omits an entry belonging to another organisation even when a row exists", async () => {
      const other = await prisma.organization.create({
        data: { key: `org-${uid()}`, name: "Other" },
      });
      const mine = await makeEntry();
      const theirs = await makeEntry({ organizationId: other.id });
      // Written straight to the table: T52.4 refuses to ADD this member, so the
      // only way to prove the read narrows too is to plant the row it would
      // have refused. The read is built from its own query and inherits nothing
      // from the write path's checks.
      const collection = await rail([{ entryId: theirs.id }, { entryId: mine.id }]);

      const body = (await read(collection.key)).json() as Body;
      expect(body.items.map((i) => i.entry?.id)).toEqual([mine.id]);
      expect(body.total).toBe(1);
    });
  });

  // --- AC 8 -----------------------------------------------------------------

  describe("AC8 — 🔒 the filter runs before the page cut", () => {
    /**
     * Many members, every other one hidden, INTERLEAVED.
     *
     * The size is the caller's: what matters is several full pages of visible
     * members with a hidden one between each pair, which 200 members at 20 a
     * page show as well as a thousand at 100, well inside the timeout (#282).
     * Built with `createMany` because the shape of the fixture is the point.
     */
    async function bigRail(size: number) {
      const typeId = await ensureType();
      const rows = Array.from({ length: size }, (_, i) => ({
        contentTypeId: typeId,
        title: `E${i}`,
        slug: `big-${i}-${uid()}`,
        status: i % 2 === 0 ? ("PUBLISHED" as const) : ("DRAFT" as const),
        ...(i % 2 === 0 ? { publishedAt: new Date() } : {}),
        data: {},
      }));
      await prisma.entry.createMany({ data: rows });
      const created = await prisma.entry.findMany({
        where: { slug: { in: rows.map((r) => r.slug) } },
        select: { id: true, slug: true, status: true },
      });
      const bySlug = new Map(created.map((e) => [e.slug, e]));
      const ordered = rows.map((r) => bySlug.get(r.slug)!);

      const collection = await prisma.collection.create({
        data: { key: `big-${uid()}`, title: "Big" },
      });
      await prisma.collectionItem.createMany({
        data: ordered.map((entry, position) => ({
          collectionId: collection.id,
          position,
          entryId: entry.id,
        })),
      });
      return {
        collection,
        visibleIds: ordered.filter((e) => e.status === "PUBLISHED").map((e) => e.id),
      };
    }

    it("pages through the visible set with no repeat and no skip", async () => {
      const { collection, visibleIds } = await bigRail(200);

      const seen: string[] = [];
      for (let page = 1; page <= 5; page += 1) {
        const body = (await read(collection.key, `?page=${page}&pageSize=20`)).json() as Body;
        expect(body.total).toBe(100);
        seen.push(...body.items.map((i) => i.entry!.id));
      }

      // Order AND identity, against the expected prefix. A set comparison would
      // pass on a page that repeated one row and skipped another.
      expect(seen).toEqual(visibleIds);
      expect(new Set(seen).size).toBe(seen.length);
    });

    it("gives a full page at every boundary, never a short one", async () => {
      // The symptom a filter-after-pagination implementation actually shows: it
      // fetches `pageSize` rows and then removes some, so every page is short
      // by however many hidden members it happened to draw.
      const { collection } = await bigRail(200);
      for (const page of [1, 2, 3]) {
        const body = (await read(collection.key, `?page=${page}&pageSize=20`)).json() as Body;
        expect(body.items, `page ${page} must be full`).toHaveLength(20);
        expect(body.items.map((i) => i.ordinal)).toEqual(
          Array.from({ length: 20 }, (_, i) => (page - 1) * 20 + i + 1),
        );
      }
    });
  });

  // --- AC 9 -----------------------------------------------------------------

  describe("AC9 — the admin read returns the hidden members and marks them", () => {
    it("marks each member with what a visitor would see, against the same fixture", async () => {
      const visible = await makeEntry();
      const draft = await makeEntry({ published: false });
      const collection = await rail([{ entryId: draft.id }, { entryId: visible.id }]);

      const actor = await asAdmin(app);
      const res = await app.inject({
        method: "GET",
        url: `/admin/collections/${collection.id}/items`,
        headers: { cookie: actor.cookie },
      });
      expect(res.statusCode).toBe(200);
      const items = res.json().items as { memberId: string; visible: boolean }[];
      // Everything the editor curated, including what nobody else can see.
      expect(items.map((i) => [i.memberId, i.visible])).toEqual([
        [draft.id, false],
        [visible.id, true],
      ]);

      // …and the mark agrees with the storefront, which is the only claim worth
      // making about it.
      const publicBody = (await read(collection.key)).json() as Body;
      expect(publicBody.items.map((i) => i.entry?.id)).toEqual(
        items.filter((i) => i.visible).map((i) => i.memberId),
      );
    });
  });
  // --- T30.181: the classes the rail's own suite did not reach --------------

  /**
   * The endpoint by name, so the file CLAIMS it.
   *
   * `conventions.test.ts` reads a file's endpoints out of its `describe` titles
   * and skips a file that names none — which is why the inventory has been
   * calling this endpoint untested while four hundred lines of adversarial
   * coverage sat here. #944 sweeps the other sixty files; this one is in this
   * bundle's remit, so it is claimed here rather than left for the sweep.
   */
  describe("GET /collections/{key} — locale, bounds, and the halves the absence claims were missing", () => {
    /** Two sisters of one document, sharing a translation group. */
    async function sisters(opts: { faPublished?: boolean; anchorDeleted?: boolean } = {}) {
      const typeId = await ensureType();
      const group = uid();
      const marker = uid();
      const en = await prisma.entry.create({
        data: {
          contentTypeId: typeId,
          title: `EN ${marker}`,
          slug: `en-${marker}`,
          locale: "en",
          status: "PUBLISHED",
          publishedAt: new Date(),
          translationGroupId: group,
          data: {},
          ...(opts.anchorDeleted ? { deletedAt: new Date() } : {}),
        },
      });
      const fa = await prisma.entry.create({
        data: {
          contentTypeId: typeId,
          title: `FA ${marker}`,
          slug: `fa-${marker}`,
          locale: "fa",
          status: opts.faPublished === false ? "DRAFT" : "PUBLISHED",
          ...(opts.faPublished === false ? {} : { publishedAt: new Date() }),
          translationGroupId: group,
          data: {},
        },
      });
      return { en, fa, marker };
    }

    it("S10 — a member with no sister in the asked-for locale is OMITTED, never rendered in the anchor's language", async () => {
      const pair = await sisters();
      const lonely = await makeEntry();
      const collection = await rail([{ entryId: pair.en.id }, { entryId: lonely.id }]);

      // The declared fallback (D52.1): omit. The two alternatives it rejected —
      // the anchor, and the instance default — would both put a reader in front
      // of a language they did not ask for, which no other read path in this
      // codebase does. `GET /content/page/:url?locale=de` on an untranslated
      // entry is a 404, not the English original.
      const fa = (await read(collection.key, "?locale=fa")).json() as Body;
      expect(fa.items.map((i) => i.entry?.id)).toEqual([pair.fa.id]);
      expect(fa.total).toBe(1);

      // Not "absent from the id list" — absent from the DOCUMENT. A title
      // leaked into a sibling field satisfies the first and not the second.
      const raw = (await read(collection.key, "?locale=fa")).body;
      expect(raw).not.toContain(lonely.title);
      expect(raw).not.toContain(lonely.slug);
      expect(raw).not.toContain(pair.en.title);

      // The positive half, which is what stops all of the above being equally
      // consistent with "the rail renders nothing in fa": the same rail at the
      // default locale shows BOTH, in curated order.
      const en = (await read(collection.key)).json() as Body;
      expect(en.items.map((i) => i.entry?.id)).toEqual([pair.en.id, lonely.id]);
    });

    it("S11 — a soft-deleted ANCHOR is omitted even though its sister is live", async () => {
      const pair = await sisters({ anchorDeleted: true });
      const visible = await makeEntry();
      const collection = await rail([{ entryId: pair.en.id }, { entryId: visible.id }]);

      // 🔴 This is the only scenario in the file where `e."deleted_at" IS NULL`
      // is load-bearing. At the default locale the lateral resolves to the
      // anchor itself and its own `deleted_at` check already excludes it, so
      // removing the anchor predicate changes nothing and every other scenario
      // stays green — measured, and on the merge request.
      //
      // With a locale asked for, the lateral looks for a SISTER and finds a
      // live one, so without the anchor check a soft-deleted document walks
      // back onto the storefront in translation. The repository's comment says
      // exactly this; until now nothing asserted it.
      const fa = (await read(collection.key, "?locale=fa")).json() as Body;
      expect(fa.items.map((i) => i.entry?.id)).toEqual([]);
      expect(fa.total).toBe(0);
      expect((await read(collection.key, "?locale=fa")).body).not.toContain(pair.fa.title);

      // And the member that should be there in `en` still is, so S11 is about
      // the deleted anchor rather than about `?locale=fa` emptying the rail.
      const en = (await read(collection.key)).json() as Body;
      expect(en.items.map((i) => i.entry?.id)).toEqual([visible.id]);
    });

    it("S12 — a sister that EXISTS but is unpublished is omitted, not fallen back to the anchor", async () => {
      const pair = await sisters({ faPublished: false });
      const collection = await rail([{ entryId: pair.en.id }]);

      const fa = (await read(collection.key, "?locale=fa")).json() as Body;
      expect(fa.items).toEqual([]);
      expect(fa.total).toBe(0);
      // The failure this excludes is the plausible one: resolve the sister,
      // find it unpublished, and quietly render the anchor instead.
      expect((await read(collection.key, "?locale=fa")).body).not.toContain(pair.en.title);
    });

    it("S13 — a locale nobody has enabled degrades to the default rather than emptying the rail", async () => {
      const entry = await makeEntry();
      const collection = await rail([{ entryId: entry.id }]);

      // `resolveRequestLocale` validates against the ENABLED set, so a hostile
      // `?locale=` can only ever produce the instance default. The failure
      // worth excluding is the other one: an unknown locale reaching the
      // lateral, matching no sister, and emptying every rail on the site.
      const junk = (await read(collection.key, "?locale=zz")).json() as Body;
      expect(junk.items.map((i) => i.entry?.id)).toEqual([entry.id]);
      expect(junk.total).toBe(1);
    });

    it("S14 — the entitlement gate has a positive half: a member entitled to it SEES it", async () => {
      const actor = {
        id: "admin_1",
        organizationId: ROOT_ORGANIZATION_ID,
        orgScope: "own_org" as const,
      };
      const categoryId = (await createPlanCategory(actor, { key: `tier-${uid()}`, name: "Tier" }))
        .category.id;
      const planId = (
        await createPlan(actor, {
          key: `gold-${uid()}`,
          name: "Gold",
          categoryId,
          volumeType: "TIME",
          termUnit: "MONTH",
          termCount: 12,
          entitlements: ["content.read"],
        })
      ).plan.id;

      const open = await makeEntry();
      const gated = await makeEntry({ requires: "content.read" });
      const collection = await rail([{ entryId: gated.id }, { entryId: open.id }]);

      // The suite already proves a guest cannot see it. On its own that is
      // equally consistent with "the gated entry is invisible to everybody",
      // which is what a broken join, a typo in the entitlement key or a
      // fixture that never wrote `requires_entitlement` would also produce.
      const guest = (await read(collection.key)).json() as Body;
      expect(guest.items.map((i) => i.entry?.id)).toEqual([open.id]);
      expect(guest.total).toBe(1);

      const member = await asUser(app);
      await activate({ userId: member.id, planId, source: "PURCHASED" });
      // The resolved set is cached in Redis, which `resetDatabase` does not
      // touch — a stale entry here would answer for a person who did not exist
      // when it was written.
      await bustEntitlements();

      const entitled = await app.inject({
        method: "GET",
        url: `/collections/${collection.key}`,
        remoteAddress: testAddress,
        headers: { cookie: member.cookie },
      });
      const body = entitled.json() as Body;
      expect(body.items.map((i) => i.entry?.id)).toEqual([gated.id, open.id]);
      expect(body.total).toBe(2);
      // And the ordinal is over what THIS reader sees: two members, 1 and 2,
      // with no gap where the guest's missing one was.
      expect(body.items.map((i) => i.ordinal)).toEqual([1, 2]);
    });

    it("S15 — nothing about a hidden member reaches the document, whatever its type", async () => {
      const draft = await makeEntry({ published: false });
      const term = await makeTerm({ active: false });
      const pending = await makeUser({ profile: "pending" });
      const profile = await prisma.publicProfile.findUniqueOrThrow({
        where: { userId: pending.id },
      });
      const visible = await makeEntry();
      const collection = await rail([
        { entryId: draft.id },
        { termId: term.id },
        { userId: pending.id },
        { entryId: visible.id },
      ]);

      const res = await read(collection.key);
      const raw = res.body;
      // Over the whole serialised body and with the needles in the NAMES, not
      // the ids: an id absent from a list says nothing about a title that
      // arrived inside a resolved summary, an error string or a facet label.
      for (const needle of [
        draft.title,
        draft.slug,
        term.name,
        term.slug,
        profile.displayName,
        profile.handle,
      ]) {
        expect(raw, `"${needle}" reached the document`).not.toContain(needle);
      }
      // Non-vacuity: the rail is not simply empty, and the needles are the kind
      // of string that WOULD show if it rendered them.
      const body = res.json() as Body;
      expect(body.items.map((i) => i.entry?.id)).toEqual([visible.id]);
      expect(raw).toContain(visible.title);
    });

    it("S16 — an out-of-range page size is REFUSED, never quietly clamped", async () => {
      const collection = await rail([{ entryId: (await makeEntry()).id }]);

      // A caller who asked for 100,000 rows and got 100 with a 200 has no way
      // to know their request was not honoured, and will page through the rail
      // believing they have seen all of it.
      for (const query of ["?pageSize=100000", "?pageSize=0", "?pageSize=-1", "?pageSize=1.5"]) {
        expectValidationError(await read(collection.key, query), "pageSize");
      }
      for (const query of ["?page=0", "?page=-3"]) {
        expectValidationError(await read(collection.key, query), "page");
      }
      expectValidationError(await read(collection.key, "?bogus=1"), "bogus");

      // This route DECLARES `locale`, so the bound is its own rather than the
      // unbounded one `validation.plugin.ts` injects into schemas that do not
      // (#929). The counter-example is worth pinning: it is what the injected
      // default should look like.
      expectValidationError(await read(collection.key, `?locale=${"x".repeat(40)}`), "locale");

      // And the defaults, so the refusals above are not the only thing the
      // schema does.
      const body = (await read(collection.key)).json() as Body;
      expect({ page: body.page, pageSize: body.pageSize }).toEqual({ page: 1, pageSize: 20 });
    });

    it("S17 — there is no write route here, and a missing route answers 404 rather than 403", async () => {
      const collection = await rail([{ entryId: (await makeEntry()).id }]);
      const admin = await asAdmin(app);

      // Asked as the MOST privileged actor on purpose: a 401 or 403 would mean
      // the route exists and is merely guarded, which is a much weaker property
      // — a guard can be widened by a role change and a missing route cannot.
      for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
        const res = await app.inject({
          method,
          url: `/collections/${collection.key}`,
          remoteAddress: testAddress,
          headers: { cookie: admin.cookie },
          ...(method === "DELETE" ? {} : { payload: {} }),
        });
        expect(res.statusCode, `${method} must not exist here`).toBe(404);
      }
      expectError(await read(`missing-${uid()}`), 404, "NOT_FOUND");
    });

    it("S18 — the rail is shared-cacheable for a guest and never for a recognised reader", async () => {
      const collection = await rail([{ entryId: (await makeEntry()).id }]);

      const guest = await read(collection.key);
      expect(guest.headers["cache-control"]).toBe("public, max-age=60");
      expect(guest.headers["set-cookie"]).toBeUndefined();

      const member = await asUser(app);
      const recognised = await app.inject({
        method: "GET",
        url: `/collections/${collection.key}`,
        remoteAddress: testAddress,
        headers: { cookie: member.cookie },
      });
      // What a recognised reader may see depends on what they are entitled to,
      // so their copy must never be the one a shared cache hands to the next
      // visitor (S14 is the body that varies).
      expect(String(recognised.headers["cache-control"])).toContain("private");
      expect(String(recognised.headers["cache-control"])).toContain("no-store");

      // #928, on this router too — filed against the content router, and this
      // scenario is what recorded that the same defect lived here. 🔴 The
      // assertion is on the GUEST copy, because `Vary` decides matching through
      // the STORED response and the personalised one is never stored: a fix
      // that varied only the signed-in branch would change nothing.
      const guestVary = String(guest.headers["vary"]).toLowerCase();
      expect(guestVary).toContain("cookie");
      expect(guestVary).toContain("authorization");
      // …and it did not overwrite what the locale layer put there.
      expect(guestVary).toContain("accept-language");
    });
  });
});
