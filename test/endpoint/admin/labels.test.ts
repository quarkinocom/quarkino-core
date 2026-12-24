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
const { asAdmin, asAdminWithCapability, asGuest, asUser } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { ownerIdsWithLabel } = await import("../../../src/services/labels/label.service.js");
const { bulkActionsForResource } = await import("../../../src/services/admin-bulk/registry.js");
const { assertOwnerReachable, LABEL_OWNER_TYPES, ADMIN_RESOURCE_KEYS } =
  await import("../../../src/services/labels/label-owner.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * Cross-entity labels (M37 T37.4).
 *
 * A label drifts into being a shadow data model — a team WILL encode state in
 * one — and that is acceptable and even useful as a signal. What is not
 * acceptable is a label reaching the storefront, or one being applied to a
 * record type nobody declared it for, so those are what these assert.
 */

describe("admin labels", () => {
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

  const post = (cookie: string, path: string, body: Record<string, unknown>) =>
    app.inject({ method: "POST", url: path, headers: { cookie }, payload: body });
  const put = (cookie: string, path: string) =>
    app.inject({ method: "PUT", url: path, headers: { cookie } });
  const del = (cookie: string, path: string) =>
    app.inject({ method: "DELETE", url: path, headers: { cookie } });

  const makeEntry = async (slug: string) => {
    const type = await prisma.contentType.create({
      data: { key: `t-${slug}`, name: "T", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: {
        contentTypeId: type.id,
        title: slug,
        slug,
        urlEncode: `u-${slug}`,
        data: {},
      },
    });
  };

  const makeLabel = (cookie: string, body: Record<string, unknown>) =>
    post(cookie, "/admin/labels", body);

  // ---------------------------------------------------------------------------
  // AC1 — applicable owner types are enforced.
  // ---------------------------------------------------------------------------

  describe("PUT /admin/labels/{key}/on/{ownerType}/{ownerId} — a mark on a record, stated as an end state", () => {
    it("refuses a label on an owner type it was not declared for (AC1)", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, {
        key: "needs_photography",
        name: "Needs photography",
        applicableOwnerTypes: ["entries"],
      });
      const order = await prisma.order.create({
        data: {
          orderNumber: "ORD-L1",
          email: "l1@example.com",
          subtotalCents: 1,
          totalCents: 1,
          netCents: 1,
          vatCents: 0,
        },
      });

      const res = await put(admin.cookie, `/admin/labels/needs_photography/on/orders/${order.id}`);

      expectError(res, 422, "VALIDATION_FAILED");
      expect(await prisma.labelAssignment.count()).toBe(0);
    });

    it("treats an empty declaration as every declared owner type", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      const entry = await makeEntry("anything");

      const res = await put(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`);

      expect(res.statusCode).toBe(200);
    });

    it("refuses an owner type the admin surface does not know", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      expectError(await put(admin.cookie, "/admin/labels/vip/on/nonsense/x"), 400, "BAD_REQUEST");
    });

    // ---------------------------------------------------------------------------
    // AC2 — idempotent.
    // ---------------------------------------------------------------------------

    it("puts the mark on, and the record reads it back", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP", colour: "#c0ffee" });
      const entry = await makeEntry("read-back");

      const res = await put(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`);

      expect(res.statusCode).toBe(200);
      // The answer is the record's WHOLE label set, not an echo of the write —
      // which is what makes it usable as the detail screen's refresh.
      expect(res.json().labels).toEqual([
        { key: "vip", name: "VIP", colour: "#c0ffee", assignedAt: expect.any(String) },
      ]);
      const row = await prisma.labelAssignment.findFirst({
        where: { ownerType: "entries", ownerId: entry.id },
        select: { assignedById: true },
      });
      // Who stuck it on is the half that makes an assignment a claim rather
      // than a flag.
      expect(row?.assignedById).toBe(admin.id);
    });

    it("🔒 gates on the OWNER capability, not the label one (AC3)", async () => {
      // Putting a mark on an order is an act on the order. An operator who may
      // edit the vocabulary but may not touch orders must not be able to
      // annotate one, and the reverse must work.
      const contentOnly = await asAdminWithCapability(app, ["content:manage"]);
      await makeLabel(contentOnly.cookie, { key: "vip", name: "VIP" });
      const order = await prisma.order.create({
        data: {
          orderNumber: "ORD-GATE",
          email: "gate@example.com",
          subtotalCents: 1,
          totalCents: 1,
          netCents: 1,
          vatCents: 0,
        },
      });

      expectError(
        await put(contentOnly.cookie, `/admin/labels/vip/on/orders/${order.id}`),
        403,
        "FORBIDDEN",
      );
      expect(await prisma.labelAssignment.count()).toBe(0);

      const orderHand = await asAdminWithCapability(app, ["orders:manage"]);
      expect(
        (await put(orderHand.cookie, `/admin/labels/vip/on/orders/${order.id}`)).statusCode,
        "the same call by somebody holding orders:manage",
      ).toBe(200);
    });

    it("refuses a record that does not exist, and writes nothing (#1051)", async () => {
      // Nothing loaded the owner. `assertResourceAllowed` checks the resource
      // TYPE against the actor's capabilities and the id was a free string, so
      // a typo in a bulk selection wrote a row `LabelAssignment` has no foreign
      // key to clean up — it cannot have one, the owner type is polymorphic.
      const admin = await asAdminWithCapability(app, ["content:manage", "orders:manage"]);
      await makeLabel(admin.cookie, { key: "chase", name: "Chase" });

      const res = await put(admin.cookie, "/admin/labels/chase/on/orders/ord_never_existed");

      expect(res.statusCode).toBe(404);
      expect(
        await prisma.labelAssignment.count({ where: { ownerId: "ord_never_existed" } }),
        "the orphan nothing sweeps",
      ).toBe(0);

      // And the other direction, without which a resolver that refused every id
      // would satisfy the assertion above.
      const order = await prisma.order.create({
        data: {
          orderNumber: "ORD-1051",
          email: "real@example.com",
          subtotalCents: 1,
          totalCents: 1,
          netCents: 1,
          vatCents: 0,
        },
      });
      expect(
        (await put(admin.cookie, `/admin/labels/chase/on/orders/${order.id}`)).statusCode,
      ).toBe(200);
    });

    it("refuses a record belonging to another organisation (#1051)", async () => {
      // The same missing line, read the other way. The scoped-tables registry
      // classifies `LabelAssignment` as global BECAUSE "every write reaches it
      // through the owner, whose own capability check runs first" — and the
      // write reached the owner's TYPE, never the owner. That justification now
      // describes `label-owner.ts`, which is the file it was describing before
      // anybody wrote it.
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "chase", name: "Chase" });
      const other = await prisma.organization.create({
        data: { key: "other-shop", name: "Other shop" },
      });
      const type = await prisma.contentType.create({
        data: { key: "t-theirs", name: "T", kind: "COLLECTION" },
      });
      const theirs = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "theirs",
          slug: "theirs",
          urlEncode: "u-theirs",
          data: {},
          organizationId: other.id,
        },
      });

      const res = await put(admin.cookie, `/admin/labels/chase/on/entries/${theirs.id}`);

      // 404 and not 403: for a record the caller cannot reach, its existence is
      // the secret, and a distinct answer would make this endpoint a membership
      // oracle over every id in the instance.
      expect(res.statusCode).toBe(404);
      expect(
        await prisma.labelAssignment.count({ where: { ownerId: theirs.id } }),
        "an operator acting for root annotated another tenant's record",
      ).toBe(0);

      // The same answer a made-up id gets, so the two cannot be told apart.
      expect(
        (await put(admin.cookie, "/admin/labels/chase/on/entries/ent_never_existed")).statusCode,
      ).toBe(404);

      // And their OWN entry still takes the mark.
      const mine = await makeEntry("mine-for-1051");
      expect(
        (await put(admin.cookie, `/admin/labels/chase/on/entries/${mine.id}`)).statusCode,
      ).toBe(200);
    });

    it("refuses to TAKE OFF a mark on another organisation's record (#1051)", async () => {
      // The removal is the more destructive half — the mark it deletes was a
      // claim somebody made — so it resolves the owner the same way.
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "chase", name: "Chase" });
      const other = await prisma.organization.create({
        data: { key: "other-shop-2", name: "Other shop" },
      });
      const type = await prisma.contentType.create({
        data: { key: "t-theirs-2", name: "T", kind: "COLLECTION" },
      });
      const theirs = await prisma.entry.create({
        data: {
          contentTypeId: type.id,
          title: "theirs",
          slug: "theirs-2",
          urlEncode: "u-theirs-2",
          data: {},
          organizationId: other.id,
        },
      });
      const label = await prisma.label.findUniqueOrThrow({ where: { key: "chase" } });
      await prisma.labelAssignment.create({
        data: {
          labelId: label.id,
          ownerType: "entries",
          ownerId: theirs.id,
          assignedById: admin.id,
        },
      });

      const res = await app.inject({
        method: "DELETE",
        url: `/admin/labels/chase/on/entries/${theirs.id}`,
        headers: { cookie: admin.cookie },
      });

      expect(res.statusCode).toBe(404);
      expect(
        await prisma.labelAssignment.count({ where: { ownerId: theirs.id } }),
        "a foreign operator cleared another tenant's mark",
      ).toBe(1);
    });

    it("401 then 403 — the session, then the capability", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      const entry = await makeEntry("gated");
      const customer = await asUser(app);

      expectError(
        await put(asGuest().cookie ?? "", `/admin/labels/vip/on/entries/${entry.id}`),
        401,
        "UNAUTHORIZED",
      );
      expect(
        (await put(customer.cookie, `/admin/labels/vip/on/entries/${entry.id}`)).statusCode,
      ).toBe(403);
      expect(await prisma.labelAssignment.count()).toBe(0);
    });

    it("applies the same label twice without complaining (AC2)", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      const entry = await makeEntry("twice");

      await put(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`);
      const second = await put(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`);

      expect(second.statusCode).toBe(200);
      expect(await prisma.labelAssignment.count()).toBe(1);
    });
  });

  describe("DELETE /admin/labels/{key}/on/{ownerType}/{ownerId} — taking the mark off, also an end state", () => {
    it("takes a real mark off, and the record reads back empty", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      const entry = await makeEntry("on-then-off");
      await put(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`);

      const res = await del(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`);

      expect(res.statusCode).toBe(200);
      expect(res.json().labels).toEqual([]);
      expect(await prisma.labelAssignment.count()).toBe(0);
    });

    it("🔒 gates removal on the owner capability too (AC3)", async () => {
      // The more destructive half: the mark it deletes was a claim somebody
      // made, and an operator who may not annotate an order should not be able
      // to clear a colleague's annotation off one either.
      const orderHand = await asAdminWithCapability(app, ["orders:manage", "content:manage"]);
      await makeLabel(orderHand.cookie, { key: "vip", name: "VIP" });
      const order = await prisma.order.create({
        data: {
          orderNumber: "ORD-DEL",
          email: "del@example.com",
          subtotalCents: 1,
          totalCents: 1,
          netCents: 1,
          vatCents: 0,
        },
      });
      await put(orderHand.cookie, `/admin/labels/vip/on/orders/${order.id}`);
      const contentOnly = await asAdminWithCapability(app, ["content:manage"]);

      expectError(
        await del(contentOnly.cookie, `/admin/labels/vip/on/orders/${order.id}`),
        403,
        "FORBIDDEN",
      );
      expect(await prisma.labelAssignment.count(), "the mark survived the refusal").toBe(1);
    });

    it("404 — a label key nobody minted", async () => {
      const admin = await asAdmin(app);
      const entry = await makeEntry("no-such-label");
      expectError(
        await del(admin.cookie, `/admin/labels/never_minted/on/entries/${entry.id}`),
        404,
        "NOT_FOUND",
      );
    });

    it("removes a label that is not there without complaining", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      const entry = await makeEntry("absent");
      // The caller's intent is the END STATE, which is already true.
      expect((await del(admin.cookie, `/admin/labels/vip/on/entries/${entry.id}`)).statusCode).toBe(
        200,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // AC3 — deleting a label takes its marks, and says how many.
  // ---------------------------------------------------------------------------

  describe("DELETE /admin/labels/{id} — the label and every mark it made", () => {
    it("404 — an id that never existed, in the standard envelope", async () => {
      const admin = await asAdmin(app);
      expectError(await del(admin.cookie, "/admin/labels/lbl_never"), 404, "NOT_FOUND");
    });

    it("🔴 F-589: the 404 `label.parent_not_found` that create answers is declared on the route", async () => {
      const admin = await asAdmin(app);
      const res = await makeLabel(admin.cookie, {
        key: "orphan",
        name: "Orphan",
        parentId: "nope",
      });
      expect(res.statusCode).toBe(404);
      const spec = app.swagger() as unknown as {
        paths: Record<string, Record<string, { operationId?: string; responses: object }>>;
      };
      const op = Object.values(spec.paths["/admin/labels/"] ?? {}).find(
        (o) => o.operationId === "createLabel",
      );
      expect(Object.keys(op!.responses)).toContain("404");
    });

    it("401 then 403 — and the label is still there afterwards", async () => {
      const admin = await asAdmin(app);
      const label = (await makeLabel(admin.cookie, { key: "vip", name: "VIP" })).json() as {
        id: string;
      };
      const customer = await asUser(app);

      expectError(
        await del(asGuest().cookie ?? "", `/admin/labels/${label.id}`),
        401,
        "UNAUTHORIZED",
      );
      expect((await del(customer.cookie, `/admin/labels/${label.id}`)).statusCode).toBe(403);
      await expectPersisted("label", { id: label.id }, { key: "vip" });
    });

    it("🔴 F-297: the audit row counts the children and the marks that go with the label", async () => {
      const admin = await asAdmin(app);
      const parent = (await makeLabel(admin.cookie, { key: "top", name: "Top" })).json() as {
        id: string;
      };
      await makeLabel(admin.cookie, { key: "mid", name: "Mid", parentId: parent.id });
      await makeLabel(admin.cookie, { key: "leaf", name: "Leaf", parentId: parent.id });
      const a = await makeEntry("one");
      const b = await makeEntry("two");
      await put(admin.cookie, `/admin/labels/top/on/entries/${a.id}`);
      await put(admin.cookie, `/admin/labels/mid/on/entries/${a.id}`);
      await put(admin.cookie, `/admin/labels/leaf/on/entries/${b.id}`);

      expect((await del(admin.cookie, `/admin/labels/${parent.id}`)).statusCode).toBe(204);

      expect(await prisma.label.count()).toBe(0);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "label.write", targetId: parent.id },
        orderBy: { createdAt: "desc" },
      });
      expect(audit.metadata).toMatchObject({
        operation: "delete",
        assignmentsRemoved: 3,
        childrenRemoved: 2,
      });
    });

    it("removes the assignments with the label and audits the count (AC3)", async () => {
      const admin = await asAdmin(app);
      const label = (await makeLabel(admin.cookie, { key: "vip", name: "VIP" })).json() as {
        id: string;
      };
      const a = await makeEntry("one");
      const b = await makeEntry("two");
      await put(admin.cookie, `/admin/labels/vip/on/entries/${a.id}`);
      await put(admin.cookie, `/admin/labels/vip/on/entries/${b.id}`);

      expect((await del(admin.cookie, `/admin/labels/${label.id}`)).statusCode).toBe(204);

      expect(await prisma.labelAssignment.count()).toBe(0);
      // Newest first: the create and the delete share a target id, so the
      // unordered read would find whichever came back first.
      const audit = await prisma.auditLog.findFirst({
        where: { action: "label.write", targetId: label.id },
        orderBy: { createdAt: "desc" },
      });
      // The count is the fact that cannot be recovered once the rows are gone.
      expect(audit?.metadata).toMatchObject({ operation: "delete", assignmentsRemoved: 2 });
    });
  });

  // ---------------------------------------------------------------------------
  // AC4 — nesting is capped.
  // ---------------------------------------------------------------------------

  describe("POST /admin/labels/ — minting a word the team will use", () => {
    it("201 — two different labels, each read back as it was written", async () => {
      const admin = await asAdmin(app);

      const bare = await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      const furnished = await makeLabel(admin.cookie, {
        key: "needs_photography",
        name: "Needs photography",
        colour: "#336699",
        description: "The listing has no usable image.",
        applicableOwnerTypes: ["entries", "media"],
        sortOrder: 7,
      });

      expect([bare.statusCode, furnished.statusCode]).toEqual([201, 201]);
      // An empty declaration is stored as an empty array rather than null: it
      // means "every declared owner type", and a null would read as unanswered.
      expect(bare.json()).toMatchObject({
        key: "vip",
        applicableOwnerTypes: [],
        sortOrder: 0,
        colour: null,
        parentId: null,
      });
      await expectPersisted(
        "label",
        { key: "needs_photography" },
        {
          name: "Needs photography",
          colour: "#336699",
          description: "The listing has no usable image.",
          applicableOwnerTypes: ["entries", "media"],
          sortOrder: 7,
        },
      );
    });

    it("422 — a declaration naming an owner type the admin surface does not know", async () => {
      const admin = await asAdmin(app);
      // A label declared for a typo is a label nobody can ever apply, and the
      // mistake is invisible until somebody tries.
      const res = await makeLabel(admin.cookie, {
        key: "vip",
        name: "VIP",
        applicableOwnerTypes: ["entries", "odrers"],
      });
      expectError(res, 422, "VALIDATION_FAILED");
      expect(res.json().error.details.fields.applicableOwnerTypes).toBeTruthy();
      expect(await prisma.label.count()).toBe(0);
    });

    it("400 — the body shape is refused before any of the rules", async () => {
      const admin = await asAdmin(app);
      // `additionalProperties: false`, and a missing `name`. Both land in the
      // schema, so the snake-case and duplicate-key checks never run.
      expectError(await makeLabel(admin.cookie, { key: "vip" }), 400, "REQUEST_VALIDATION");
      expectError(
        await makeLabel(admin.cookie, { key: "vip", name: "VIP", parent: "x" }),
        400,
        "REQUEST_VALIDATION",
      );
    });

    it("401 then 403 — the session, then the capability", async () => {
      const customer = await asUser(app);
      expectError(
        await post(asGuest().cookie ?? "", "/admin/labels", { key: "vip", name: "VIP" }),
        401,
        "UNAUTHORIZED",
      );
      expect(
        (await post(customer.cookie, "/admin/labels", { key: "vip", name: "VIP" })).statusCode,
      ).toBe(403);
      expect(await prisma.label.count()).toBe(0);
    });

    it("refuses nesting beyond the cap (AC4)", async () => {
      const admin = await asAdmin(app);
      const root = (await makeLabel(admin.cookie, { key: "a", name: "A" })).json() as {
        id: string;
      };
      const child = (
        await makeLabel(admin.cookie, { key: "b", name: "B", parentId: root.id })
      ).json() as { id: string };

      const tooDeep = await makeLabel(admin.cookie, { key: "c", name: "C", parentId: child.id });

      expectError(tooDeep, 409, "CONFLICT");
    });

    it("refuses a key that is not lower snake case", async () => {
      const admin = await asAdmin(app);
      expectError(
        await makeLabel(admin.cookie, { key: "Not Snake", name: "x" }),
        422,
        "VALIDATION_FAILED",
      );
    });

    it("refuses a duplicate key", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
      expectError(await makeLabel(admin.cookie, { key: "vip", name: "Again" }), 409, "CONFLICT");
    });
  });

  // ---------------------------------------------------------------------------
  // T37.4b — filtering and bulk.
  // ---------------------------------------------------------------------------

  describe("GET /admin/labels/ — the vocabulary, in the order the team arranged it", () => {
    const list = (cookie: string, query = "") =>
      app.inject({ method: "GET", url: `/admin/labels${query}`, headers: { cookie } });

    it("🔴 F-298: an operator who may label orders can read the vocabulary they apply", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "chase", name: "Chase" });
      const ordersOnly = await asAdminWithCapability(app, ["orders:manage"]);
      const res = await list(ordersOnly.cookie);
      expect(res.statusCode).toBe(200);
      expect(res.json().labels.map((l: { key: string }) => l.key)).toEqual(["chase"]);

      // An operator holding no desk that takes labels still has no business here.
      const none = await asAdminWithCapability(app, ["audit:read" as never]);
      expect((await list(none.cookie)).statusCode).toBe(403);
    });

    it("🔴 200 — `ownerType` keeps what that kind may carry, and the kinds are listed (#222)", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "any", name: "Any" });
      await makeLabel(admin.cookie, {
        key: "late",
        name: "Late",
        applicableOwnerTypes: ["orders"],
      });
      await makeLabel(admin.cookie, {
        key: "draft",
        name: "Draft",
        applicableOwnerTypes: ["entries"],
      });

      const orders = (await list(admin.cookie, "?ownerType=orders")).json();
      expect(orders.labels.map((l: { key: string }) => l.key)).toEqual(["any", "late"]);
      expect(orders.total).toBe(2);
      expect(orders.ownerTypes).toEqual(expect.arrayContaining(["orders", "entries", "users"]));
      // With the search, both narrow.
      expect((await list(admin.cookie, "?ownerType=orders&q=draft")).json().total).toBe(0);
      expect((await list(admin.cookie, "?ownerType=entry")).statusCode).toBe(400);
    });

    it("200 — the default order is the arranged one, then the key", async () => {
      const admin = await asAdmin(app);
      await makeLabel(admin.cookie, { key: "zulu", name: "Zulu", sortOrder: 1 });
      await makeLabel(admin.cookie, { key: "alpha", name: "Alpha", sortOrder: 5 });
      await makeLabel(admin.cookie, { key: "bravo", name: "Bravo", sortOrder: 1 });

      const body = (await list(admin.cookie)).json();

      // `sortOrder` first, `key` to break the tie — a vocabulary is read in the
      // order somebody arranged it, and alphabetically only where they did not.
      expect(body.labels.map((l: { key: string }) => l.key)).toEqual(["bravo", "zulu", "alpha"]);
      expect([body.total, body.page, body.pageSize]).toEqual([3, 1, 20]);
    });

    it("200 — sorted by key, and paged, with the total counting the whole set", async () => {
      const admin = await asAdmin(app);
      for (const key of ["delta", "alpha", "charlie", "bravo"]) {
        await makeLabel(admin.cookie, { key, name: key });
      }

      const first = (await list(admin.cookie, "?sort=key&pageSize=2")).json();
      const second = (await list(admin.cookie, "?sort=key&page=2&pageSize=2")).json();

      expect(first.labels.map((l: { key: string }) => l.key)).toEqual(["alpha", "bravo"]);
      expect(second.labels.map((l: { key: string }) => l.key)).toEqual(["charlie", "delta"]);
      // The total is the whole set on both pages, from the same predicate the
      // rows came from — a total computed separately is #531's leak.
      expect([first.total, second.total]).toEqual([4, 4]);
    });

    it("200 — an instance with no labels answers an empty list, not a 404", async () => {
      const admin = await asAdmin(app);
      const body = (await list(admin.cookie)).json();
      expect(body).toMatchObject({ labels: [], total: 0, page: 1, pageSize: 20 });
    });

    it("400 — the querystring is closed, and the page bounds are enforced", async () => {
      const admin = await asAdmin(app);
      expectError(await list(admin.cookie, "?colour=red"), 400, "REQUEST_VALIDATION");
      expectError(await list(admin.cookie, "?page=0"), 400, "REQUEST_VALIDATION");
      expectError(await list(admin.cookie, "?pageSize=101"), 400, "REQUEST_VALIDATION");
    });

    it("401 then 403 — the session, then the capability", async () => {
      const customer = await asUser(app);
      expectError(await list(asGuest().cookie ?? ""), 401, "UNAUTHORIZED");
      expect((await list(customer.cookie)).statusCode).toBe(403);
    });
  });

  it("finds the labelled records, and only those (AC1)", async () => {
    const admin = await asAdmin(app);
    await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
    const marked = await makeEntry("marked");
    await makeEntry("unmarked");
    await put(admin.cookie, `/admin/labels/vip/on/entries/${marked.id}`);

    expect(await ownerIdsWithLabel("vip", "entries")).toEqual([marked.id]);
  });

  it("serves the by-record lookup from the index, not a scan (AC4)", async () => {
    const admin = await asAdmin(app);
    const label = (await makeLabel(admin.cookie, { key: "vip", name: "VIP" })).json() as {
      id: string;
    };
    // Enough rows, spread over enough owners, that a sequential scan is the
    // more expensive plan. A query plan asserted on a handful of rows proves
    // nothing — Postgres scans ten rows whatever indexes exist.
    await prisma.labelAssignment.createMany({
      data: Array.from({ length: 4000 }, (_, i) => ({
        labelId: label.id,
        ownerType: "entries",
        ownerId: `filler_${i}`,
        assignedById: admin.id,
      })),
      skipDuplicates: true,
    });
    await prisma.$executeRawUnsafe('ANALYZE "label_assignments"');

    const plan = (await prisma.$queryRawUnsafe(
      `EXPLAIN SELECT * FROM "label_assignments"
         WHERE "owner_type" = 'entries' AND "owner_id" = 'filler_7'`,
    )) as { "QUERY PLAN": string }[];
    const text = plan.map((line) => line["QUERY PLAN"]).join("\n");

    expect(text, `the label lookup fell back to a scan:\n${text}`).toContain(
      "label_assignments_owner_type_owner_id_idx",
    );
  }, 60_000);

  it("registers apply and remove as bulk actions on every labellable resource", async () => {
    // A mark you cannot apply in bulk is a mark nobody uses.
    for (const resource of ["entries", "orders", "users", "cases"]) {
      const actions = bulkActionsForResource(resource).map((a) => a.action);
      expect(actions, resource).toContain("apply_label");
      expect(actions, resource).toContain("remove_label");
    }
  });

  it("refuses a bulk label action with no label named", async () => {
    const admin = await asAdmin(app);
    const entry = await makeEntry("bulk");
    const res = await post(admin.cookie, "/admin/bulk/entries", {
      action: "apply_label",
      ids: [entry.id],
      params: {},
    });
    // Rejected once, before the loop, rather than failing every id separately.
    expectError(res, 400, "BAD_REQUEST");
  });

  it("applies a label across a selection", async () => {
    const admin = await asAdmin(app);
    await makeLabel(admin.cookie, { key: "vip", name: "VIP" });
    const a = await makeEntry("b1");
    const b = await makeEntry("b2");

    const res = await post(admin.cookie, "/admin/bulk/entries", {
      action: "apply_label",
      ids: [a.id, b.id],
      params: { label: "vip" },
    });

    expect(res.statusCode).toBe(200);
    expect(await prisma.labelAssignment.count()).toBe(2);
  });

  it("keeps a label filter in a saved view across a reload (AC3)", async () => {
    const admin = await asAdmin(app);
    const created = await post(admin.cookie, "/admin/saved-views", {
      resource: "entries",
      name: "Needs photography",
      query: { label: "needs_photography" },
    });
    expect(created.statusCode).toBe(201);

    const reloaded = await app.inject({
      method: "GET",
      url: "/admin/saved-views?resource=entries",
      headers: { cookie: admin.cookie },
    });
    const body = reloaded.json() as { views: { query: unknown }[] };
    // A saved view stores the whole query object, so a label filter persists
    // without saved views knowing labels exist.
    expect(JSON.stringify(body)).toContain("needs_photography");
  });
});

/**
 * The owner resolver is complete, and every one of its predicates runs (#1051).
 *
 * The `satisfies Record<AdminResource, OwnerLookup>` in `label-owner.ts` makes
 * a MISSING resource a compile error, which is the half that matters — a new
 * admin resource cannot be added without deciding what a label on it means.
 * What the compiler cannot say is whether each of the thirteen queries actually
 * executes against the live schema, so this runs all of them.
 *
 * Both directions, because "returns false for everything" would pass the first
 * assertion on its own and is exactly what a broken predicate looks like.
 */
describe("the label owner registry (#1051)", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  it("covers exactly the admin resources, and refuses a made-up id on every one", async () => {
    expect([...LABEL_OWNER_TYPES].sort()).toEqual([...ADMIN_RESOURCE_KEYS].sort());
    expect(LABEL_OWNER_TYPES.length).toBeGreaterThanOrEqual(13);

    const reach = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };
    for (const resource of LABEL_OWNER_TYPES) {
      await expect(
        assertOwnerReachable(resource, `no_such_${resource}`, reach),
        `${resource} answered something other than a refusal`,
      ).rejects.toMatchObject({ statusCode: 404 });
    }
  });

  it("finds a real row for a scoped resource and a global one alike", async () => {
    const reach = { organizationId: ROOT_ORGANIZATION_ID, orgScope: "own_org" as const };

    // Scoped: the entry is in the caller's organisation.
    const type = await prisma.contentType.create({
      data: { key: "t-reg", name: "T", kind: "COLLECTION" },
    });
    const entry = await prisma.entry.create({
      data: { contentTypeId: type.id, title: "r", slug: "r", urlEncode: "u-r", data: {} },
    });
    await expect(assertOwnerReachable("entries", entry.id, reach)).resolves.toBeUndefined();

    // Instance-wide by declaration: a person is not a tenant's record, so the
    // existence check is the whole check.
    const user = await prisma.user.create({ data: { email: "reg@x.test" } });
    await expect(assertOwnerReachable("users", user.id, reach)).resolves.toBeUndefined();
  });
});
