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
const { asAdmin, asAdminWithout, asGuest, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { labelsFor } = await import("../../../src/services/labels/label.service.js");

/**
 * Which labels an operator may use (M56 T56.7, #227).
 *
 * The precedent this comes from stores exactly this list and enforces NOTHING:
 * it filters the dropdown and leaves the assignment endpoint open, so an
 * operator who knows a label's key can still apply it. A filtered dropdown is
 * not a control — it is a control-shaped affordance, which is worse than none
 * because somebody will rely on it.
 *
 * So the assertion that matters here is not that the list hides the label. It
 * is that naming the label's key directly is REFUSED, and it is written first.
 */
describe("label visibility per operator", () => {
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

  const makeEntry = async (slug: string) => {
    const type = await prisma.contentType.create({
      data: { key: `t-${slug}`, name: "T", kind: "COLLECTION" },
    });
    return prisma.entry.create({
      data: { contentTypeId: type.id, title: slug, slug, urlEncode: `u-${slug}`, data: {} },
    });
  };

  const makeLabel = async (cookie: string, key: string) => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/labels",
      headers: { cookie },
      payload: { key, name: key },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; key: string };
  };

  const setOperators = (cookie: string, labelId: string, userIds: string[]) =>
    app.inject({
      method: "PUT",
      url: `/admin/labels/${labelId}/operators`,
      headers: { cookie },
      payload: { userIds },
    });

  /** The rows of the list, with whether the caller may apply each (#133). */
  const listRows = async (cookie: string) => {
    const res = await app.inject({ method: "GET", url: "/admin/labels", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return (res.json() as { labels: { key: string; canApply: boolean }[] }).labels;
  };

  /** The keys of the labels the caller may APPLY: what a picker offers. */
  const listLabelKeys = async (cookie: string) =>
    (await listRows(cookie)).filter((label) => label.canApply).map((label) => label.key);

  const listAllLabelKeys = async (cookie: string) => {
    const res = await app.inject({ method: "GET", url: "/admin/labels", headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return (res.json() as { labels: { key: string }[] }).labels.map((label) => label.key);
  };

  const apply = (cookie: string, key: string, entryId: string) =>
    app.inject({
      method: "PUT",
      url: `/admin/labels/${key}/on/entries/${entryId}`,
      headers: { cookie },
    });

  // ---------------------------------------------------------------------------
  // 🔒 AC3 first — the assertion the precedent does not have.
  // ---------------------------------------------------------------------------

  describe("PUT /admin/labels/{key}/on/{ownerType}/{ownerId} — the restriction is a control, not a filter", () => {
    it("🔒 REFUSES an operator who names a restricted label's key directly", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const entry = await makeEntry("target-1");
      expect((await setOperators(owner.cookie, label.id, [owner.id])).statusCode).toBe(200);

      const res = await apply(other.cookie, "escalated", entry.id);

      // 403 and NOT 404: the label's existence is not the secret. A restricted
      // label is one a colleague is openly using, and "no such label" would send
      // this operator to raise a bug about something they can see happening.
      expect(res.statusCode).toBe(403);
      expect(res.json().error.message).toContain("escalated");
      expect(await prisma.labelAssignment.count()).toBe(0);
    });
  });

  describe("DELETE /admin/labels/{key}/on/{ownerType}/{ownerId} — and removal is the more destructive half", () => {
    it("🔒 refuses that operator taking a restricted label OFF a record too", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const entry = await makeEntry("target-2");
      expect((await apply(owner.cookie, "escalated", entry.id)).statusCode).toBe(200);
      await setOperators(owner.cookie, label.id, [owner.id]);

      const res = await app.inject({
        method: "DELETE",
        url: `/admin/labels/escalated/on/entries/${entry.id}`,
        headers: { cookie: other.cookie },
      });

      // Removal is the more destructive half: the mark it deletes was a claim
      // somebody made. #227 asks which labels an operator may USE, and clearing
      // a colleague's mark is using it.
      expect(res.statusCode).toBe(403);
      expect(await prisma.labelAssignment.count()).toBe(1);
    });
  });

  describe("GET /admin/labels/ — what this operator may see", () => {
    it("serves the operator who IS on the list", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const entry = await makeEntry("target-3");
      await setOperators(owner.cookie, label.id, [owner.id]);

      expect((await apply(owner.cookie, "escalated", entry.id)).statusCode).toBe(200);
      expect(await prisma.labelAssignment.count()).toBe(1);
    });

    // ---------------------------------------------------------------------------
    // AC1 — empty means everyone, so the feature is off until it is used.
    // ---------------------------------------------------------------------------

    it("leaves an untouched label usable by everybody (AC1)", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      await makeLabel(owner.cookie, "routine");
      const entry = await makeEntry("target-4");

      expect(await listLabelKeys(other.cookie)).toContain("routine");
      expect((await apply(other.cookie, "routine", entry.id)).statusCode).toBe(200);
    });

    it("gives a label back to everybody when the list is emptied", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const entry = await makeEntry("target-5");
      await setOperators(owner.cookie, label.id, [owner.id]);
      expect(await listLabelKeys(other.cookie)).not.toContain("escalated");

      await setOperators(owner.cookie, label.id, []);

      // An empty array is the way OFF, and it has to be, or a label restricted by
      // mistake could only be freed by deleting it and losing every mark.
      expect(await listLabelKeys(other.cookie)).toContain("escalated");
      expect((await apply(other.cookie, "escalated", entry.id)).statusCode).toBe(200);
    });

    // ---------------------------------------------------------------------------
    // 🔒 AC2 — and the list hides it.
    // ---------------------------------------------------------------------------

    it("🔴 #133: SHOWS a restricted label to an operator who is not on the list, flagged `canApply: false`", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      await makeLabel(owner.cookie, "routine");
      await setOperators(owner.cookie, label.id, [owner.id]);

      // The premise first: `routine` proves the list is not simply empty, which
      // is what a narrowing test looks like when the fixture never worked.
      // Listed, so the operator can read a label they find on a record; not
      // applicable, which `assertLabelUsable` enforces on the write as before.
      expect((await listAllLabelKeys(other.cookie)).sort()).toEqual(["escalated", "routine"]);
      expect(
        Object.fromEntries((await listRows(other.cookie)).map((row) => [row.key, row.canApply])),
      ).toEqual({ escalated: false, routine: true });
      expect(await listLabelKeys(other.cookie)).toEqual(["routine"]);
      expect((await listLabelKeys(owner.cookie)).sort()).toEqual(["escalated", "routine"]);
    });

    it("counts what it shows — the total is the rows' own", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      await makeLabel(owner.cookie, "routine");
      await setOperators(owner.cookie, label.id, [owner.id]);

      const res = await app.inject({
        method: "GET",
        url: "/admin/labels",
        headers: { cookie: other.cookie },
      });

      // Nothing is narrowed any more, so the count says what the rows say.
      expect(res.json().total).toBe(2);
      expect(res.json().labels).toHaveLength(2);
      expect(await prisma.label.count()).toBe(2);
    });
  });

  // ---------------------------------------------------------------------------
  // 🔒 AC4 — revoking the right is not revoking what was done with it.
  // ---------------------------------------------------------------------------

  describe("PUT /admin/labels/{id}/operators — who may use a label is a grant", () => {
    it("🔒 keeps the marks an operator already applied after they are removed", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const entry = await makeEntry("target-6");
      expect((await apply(other.cookie, "escalated", entry.id)).statusCode).toBe(200);

      await setOperators(owner.cookie, label.id, [owner.id]);

      // A label assignment is a historical claim with an author. Removing the
      // right to apply one is not removing what was applied — the alternative
      // would quietly rewrite a record's history as a side effect of a
      // permission change.
      const marks = await prisma.labelAssignment.findMany();
      expect(marks).toHaveLength(1);
      expect(marks[0]!.assignedById).toBe(other.id);
      expect((await labelsFor("entries", entry.id)).map((mark) => mark.key)).toEqual(["escalated"]);
      // And it still RENDERS on the record — `labelsFor` is what a detail screen
      // reads, and it is deliberately not filtered. Hiding the mark would make
      // the same record look labelled to one operator and unlabelled to another,
      // which is a worse answer than showing a label somebody may not apply.
    });

    // ---------------------------------------------------------------------------
    // AC5 — the cascades.
    // ---------------------------------------------------------------------------

    it("takes the grants with the label, and with the account", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const one = await makeLabel(owner.cookie, "one");
      const two = await makeLabel(owner.cookie, "two");
      await setOperators(owner.cookie, one.id, [owner.id, other.id]);
      await setOperators(owner.cookie, two.id, [other.id]);
      expect(await prisma.labelOperator.count()).toBe(3);

      await prisma.label.delete({ where: { id: one.id } });
      expect(await prisma.labelOperator.count()).toBe(1);

      await prisma.user.delete({ where: { id: other.id } });
      expect(await prisma.labelOperator.count()).toBe(0);
    });

    // ---------------------------------------------------------------------------
    // AC7, AC8 — the gate and the record.
    // ---------------------------------------------------------------------------

    it("needs the same gate as editing the label", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      // `orders:manage` can assign labels to orders but is not the labels gate,
      // which is `entries` — the same one `createLabel` asks for.
      const outsider = await asAdmin(app, ["orders:manage"]);

      expect((await setOperators(outsider.cookie, label.id, [owner.id])).statusCode).toBe(403);
      const read = await app.inject({
        method: "GET",
        url: `/admin/labels/${label.id}/operators`,
        headers: { cookie: outsider.cookie },
      });
      expect(read.statusCode).toBe(403);
    });

    it("refuses an anonymous caller", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const res = await app.inject({
        method: "PUT",
        url: `/admin/labels/${label.id}/operators`,
        payload: { userIds: [] },
      });
      expect(res.statusCode).toBe(401);
    });

    it("records the change — who may use a label is a grant (AC8)", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");

      await setOperators(owner.cookie, label.id, [owner.id]);

      const rows = await prisma.auditLog.findMany({
        where: { action: AuditAction.LabelWrite, targetId: label.id },
      });
      const grant = rows.find(
        (row) => (row.metadata as { operation?: string } | null)?.operation === "set_operators",
      );
      expect(grant).toBeDefined();
      expect(grant!.metadata).toMatchObject({ key: "escalated", operatorIds: [owner.id] });
    });

    it("refuses an id that is not an administrator, naming the problem", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");

      const res = await setOperators(owner.cookie, label.id, [owner.id, "no-such-user"]);

      // Named, not silently dropped. A list that quietly lost an id reads as a
      // grant that was made, and the person it was meant for finds out by not
      // being able to work.
      expect(res.statusCode).toBe(422);
      expect(await prisma.labelOperator.count()).toBe(0);
    });

    it("answers 404 for a label that does not exist", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      expect((await setOperators(owner.cookie, "no-such-label", [])).statusCode).toBe(404);
    });

    it("is idempotent and replaces rather than accumulates", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const other = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");

      await setOperators(owner.cookie, label.id, [owner.id, other.id]);
      await setOperators(owner.cookie, label.id, [other.id]);

      const rows = await prisma.labelOperator.findMany({ where: { labelId: label.id } });
      expect(rows.map((row) => row.userId)).toEqual([other.id]);
    });
  });

  describe("GET /admin/labels/{id}/operators — the grant list, ids and nothing else", () => {
    it("200 — the ids the label is restricted to, and no way to name anybody", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      await setOperators(owner.cookie, label.id, [owner.id]);

      const res = await app.inject({
        method: "GET",
        url: `/admin/labels/${label.id}/operators`,
        headers: { cookie: owner.cookie },
      });

      expect(res.json()).toEqual({ userIds: [owner.id] });
      // A permission surface is not a directory: a label screen must not become a
      // way to enumerate colleagues by name or address.
      expect(res.body).not.toContain("@");
    });

    it("200 — an untouched label answers an empty list, which means everybody", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");

      const res = await app.inject({
        method: "GET",
        url: `/admin/labels/${label.id}/operators`,
        headers: { cookie: owner.cookie },
      });

      // Empty means EVERY operator holding the gate, not "nobody". That is what
      // keeps the feature off until somebody uses it, and it is why the empty
      // case is asserted here rather than assumed.
      expect(res.json()).toEqual({ userIds: [] });
    });

    it("🔒 carries no name and no address even when the operators have both", async () => {
      const owner = await asAdmin(app, ["content:manage"], {
        email: "sentinel-operator@example.com",
        firstName: "Sentinel",
        lastName: "Person",
      });
      const label = await makeLabel(owner.cookie, "escalated");
      await setOperators(owner.cookie, label.id, [owner.id]);

      const res = await app.inject({
        method: "GET",
        url: `/admin/labels/${label.id}/operators`,
        headers: { cookie: owner.cookie },
      });

      // On the response BYTES. A label screen is a permission surface, and a
      // permission surface that resolves ids into people is a staff directory
      // anybody holding the labels gate can read.
      for (const sentinel of ["sentinel-operator@example.com", "Sentinel", "Person"]) {
        expect(res.body, `"${sentinel}" reached the operator list`).not.toContain(sentinel);
      }
    });

    it("404 — a label id that never existed", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const res = await app.inject({
        method: "GET",
        url: "/admin/labels/lbl_never/operators",
        headers: { cookie: owner.cookie },
      });
      expectError(res, 404, "NOT_FOUND");
    });

    it("401 then 403 — the session, then the capability", async () => {
      const owner = await asAdmin(app, ["content:manage"]);
      const label = await makeLabel(owner.cookie, "escalated");
      const outsider = await asAdminWithout(app, "content:manage");
      const read = (cookie: string) =>
        app.inject({
          method: "GET",
          url: `/admin/labels/${label.id}/operators`,
          headers: { cookie },
        });

      expectError(await read(asGuest().cookie ?? ""), 401, "UNAUTHORIZED");
      expectError(await read(outsider.cookie), 403, "FORBIDDEN");
    });
  });

  it("🔴 is the instance's list: an operator of one organisation neither reads nor replaces it (#222)", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const label = await makeLabel(owner.cookie, "escalated");
    await setOperators(owner.cookie, label.id, [owner.id]);
    const shop = await prisma.organization.create({ data: { key: "shop", name: "Shop" } });
    const tenant = await asOperatorIn(app, shop, ["content:manage"]);

    for (const [method, payload] of [
      ["GET", undefined],
      ["PUT", { userIds: [] }],
    ] as const) {
      const res = await app.inject({
        method,
        url: `/admin/labels/${label.id}/operators`,
        headers: tenant.headers,
        payload,
      });
      expect(expectError(res, 403, "FORBIDDEN").key).toBe("label.operators_instance_only");
      expect(res.body).not.toContain(owner.id);
    }
    expect(await prisma.labelOperator.count({ where: { labelId: label.id } })).toBe(1);
  });

  it("exports an operator's own grants in their data bundle", async () => {
    const owner = await asAdmin(app, ["content:manage"]);
    const label = await makeLabel(owner.cookie, "escalated");
    await setOperators(owner.cookie, label.id, [owner.id]);

    const { buildExportBundle } = await import("../../../src/services/privacy/export-bundle.js");
    const bundle = await buildExportBundle(owner.id);

    // The map entry is only half the work: a model classified for export and
    // never rendered fails nothing at runtime, because the section exists and
    // is simply empty.
    const organizations = bundle.sections.organizations as {
      labels: { label: string; grantedAt: string }[];
    };
    expect(organizations.labels).toHaveLength(1);
    expect(organizations.labels[0]!.label).toBe("escalated");
  });
});
