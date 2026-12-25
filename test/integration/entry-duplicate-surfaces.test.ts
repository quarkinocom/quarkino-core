import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { giveSystemRole } from "../helpers/actors.js";
import type { FastifyInstance } from "fastify";

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  revalidationQueue: { add: vi.fn() },
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { rootAccess } = await import("../helpers/access.js");
const { createContentType, attachField } =
  await import("../../src/repositories/content/content-type.repository.js");
const { createContentField } =
  await import("../../src/repositories/content/content-field.repository.js");
const { createEntryForAdmin } = await import("../../src/services/content/entry-admin.service.js");

/**
 * Provenance and the surfaces a duplication is reached through (M45 T45.1d).
 *
 * The provenance columns are RECORDED VALUES rather than foreign keys, and
 * AC3 is what decides that: an operator duplicates a piece precisely so they
 * can throw the first one away, and a copy that lost its origin to a `SetNull`
 * — or blocked the delete — would be the wrong answer twice over.
 */
describe("duplication provenance and surfaces", () => {
  let app: FastifyInstance;
  let adminCookie: string;
  let adminId: string;
  let sourceId: string;
  let typeId: string;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await resetDatabase();
  });

  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
    const admin = await prisma.user.create({
      data: { email: "admin@example.test", role: "ADMIN" },
    });
    adminId = admin.id;
    await giveSystemRole(admin.id, "super_admin");
    adminCookie = `access_token=${app.jwt.sign({ userId: admin.id })}`;

    const type = await createContentType({ key: "piece", name: "Piece", kind: "COLLECTION" });
    typeId = type.id;
    const headline = await createContentField({ key: "headline", label: "Headline", type: "TEXT" });
    await attachField(type.id, {
      fieldId: headline.id,
      sortOrder: 0,
      required: false,
      labelOverride: null,
      group: null,
    });
    sourceId = (
      await createEntryForAdmin(
        { contentTypeId: type.id, title: "Coat", slug: "coat", data: { headline: "A coat" } },
        admin.id,
        rootAccess(),
      )
    ).id;
  });

  const duplicate = (id = sourceId, payload: Record<string, unknown> = {}) =>
    app.inject({
      method: "POST",
      url: `/admin/entries/${id}/duplicate`,
      headers: { cookie: adminCookie },
      payload,
    });

  /** AC1 — origin and actor recorded, and readable. */
  it("records the origin entry and the acting operator, and serves both", async () => {
    const res = await duplicate();
    expect(res.statusCode).toBe(201);
    const copy = res.json().entries[0];
    expect(copy.duplicatedFromEntryId).toBe(sourceId);
    expect(copy.duplicatedBy.id).toBe(adminId);

    const read = await app.inject({
      method: "GET",
      url: `/admin/entries/${copy.id}`,
      headers: { cookie: adminCookie },
    });
    expect(read.json().entry.duplicatedFromEntryId).toBe(sourceId);
    expect(read.json().entry.duplicatedBy.id).toBe(adminId);
  });

  it("leaves an entry that was authored rather than copied with no provenance", async () => {
    const read = await app.inject({
      method: "GET",
      url: `/admin/entries/${sourceId}`,
      headers: { cookie: adminCookie },
    });
    expect(read.json().entry.duplicatedFromEntryId).toBeNull();
    expect(read.json().entry.duplicatedBy).toBeNull();
  });

  /** AC2 — one request, ten copies, each with its own origin. */
  it("duplicates ten entries in one bulk request, each recording its own origin", async () => {
    const ids: string[] = [];
    for (let n = 0; n < 10; n += 1) {
      ids.push(
        (
          await createEntryForAdmin(
            {
              contentTypeId: typeId,
              title: `Piece ${n}`,
              slug: `piece-${n}`,
              data: { headline: `Piece ${n}` },
            },
            adminId,
            rootAccess(),
          )
        ).id,
      );
    }

    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/entries",
      headers: { cookie: adminCookie },
      payload: { action: "duplicate", ids },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().succeeded).toBe(10);

    const copies = await prisma.entry.findMany({
      where: { duplicatedFromEntryId: { in: ids } },
      select: { duplicatedFromEntryId: true, status: true },
    });
    expect(copies).toHaveLength(10);
    expect(new Set(copies.map((c) => c.duplicatedFromEntryId)).size).toBe(10);
    expect(new Set(copies.map((c) => c.status))).toEqual(new Set(["DRAFT"]));
  });

  it("refuses a bulk copy scope naming something that is not a concern, before any id runs", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/bulk/entries",
      headers: { cookie: adminCookie },
      payload: { action: "duplicate", ids: [sourceId], params: { scope: { attachment: false } } },
    });
    expect(res.statusCode).toBe(400);
    expect(await prisma.entry.count({ where: { duplicatedFromEntryId: sourceId } })).toBe(0);
  });

  /** AC3 — the origin deleted; the copy keeps its provenance rather than dangling. */
  it("keeps the copy and its recorded provenance when the origin is deleted", async () => {
    const copyId = (await duplicate()).json().entries[0].id;

    const deleted = await app.inject({
      method: "DELETE",
      url: `/admin/entries/${sourceId}`,
      headers: { cookie: adminCookie },
    });
    expect(deleted.statusCode).toBe(204);
    // A hard delete too, so the answer does not depend on the soft-delete flag.
    await prisma.entry.delete({ where: { id: sourceId } });

    const survivor = await prisma.entry.findUniqueOrThrow({ where: { id: copyId } });
    expect(survivor.duplicatedFromEntryId).toBe(sourceId);
    expect(survivor.duplicatedByUserId).toBe(adminId);
  });

  /** AC4 — the change history records the duplication. */
  it("records the duplication in the change history", async () => {
    const copyId = (await duplicate()).json().entries[0].id;

    const records = await prisma.changeRecord.findMany({
      where: { targetType: "entry", targetId: copyId },
    });
    expect(records).toHaveLength(1);
    expect(records[0]!.operation).toBe("CREATE");
    expect(records[0]!.actorId).toBe(adminId);
  });

  it("passes the copy scope through as the request body", async () => {
    const res = await duplicate(sourceId, { scope: { prices: false }, title: "Coat, second cut" });
    expect(res.statusCode).toBe(201);
    expect(res.json().scope.prices).toBe(false);
    expect(res.json().entries[0].title).toBe("Coat, second cut");
    expect(res.json().children).toEqual({ rule: "carried", copied: 0, depth: 0 });
  });

  it("refuses a body naming a concern that does not exist", async () => {
    expect((await duplicate(sourceId, { scope: { attachment: false } })).statusCode).toBe(400);
    expect((await duplicate(sourceId, { count: 0 })).statusCode).toBe(400);
    expect((await duplicate(sourceId, { nonsense: true })).statusCode).toBe(400);
  });

  it("is 404 for an entry that does not exist, and 401 without a session", async () => {
    expect((await duplicate("does-not-exist")).statusCode).toBe(404);
    const anonymous = await app.inject({
      method: "POST",
      url: `/admin/entries/${sourceId}/duplicate`,
      payload: {},
    });
    expect(anonymous.statusCode).toBe(401);
  });

  /**
   * 🔒 The source is read through BOTH access axes.
   *
   * A duplication CREATES an entry from another one, so an operator who may not
   * read the source must not be able to make an unrestricted copy of it — which
   * would be a way around the restriction rather than a copy of it. Refused as a
   * 404, on the T33.3b convention: the caller must not learn it exists.
   */
  it("refuses a source restricted to roles the operator does not hold", async () => {
    // A role nobody in this test holds — the restriction has to be real, and a
    // restriction to a role the actor happens to have would prove nothing.
    const secret = await prisma.role.create({
      data: { key: "secret_desk", name: "Secret desk", level: 40 },
    });
    await prisma.entry.update({
      where: { id: sourceId },
      data: { visibleToRoleIds: { set: [secret.id] } },
    });
    const outsider = await prisma.user.create({
      data: { email: "out@example.test", role: "ADMIN" },
    });
    await giveSystemRole(outsider.id, "editor");
    const cookie = `access_token=${app.jwt.sign({ userId: outsider.id })}`;

    const res = await app.inject({
      method: "POST",
      url: `/admin/entries/${sourceId}/duplicate`,
      headers: { cookie },
      payload: {},
    });
    expect([403, 404]).toContain(res.statusCode);
    expect(await prisma.entry.count({ where: { duplicatedFromEntryId: sourceId } })).toBe(0);
  });

  it("refuses a source belonging to another organisation, as a 404", async () => {
    const other = await prisma.organization.create({ data: { key: "other", name: "Other" } });
    await prisma.entry.update({
      where: { id: sourceId },
      data: { organizationId: other.id },
    });

    const res = await duplicate();
    expect(res.statusCode).toBe(404);
    expect(await prisma.entry.count({ where: { duplicatedFromEntryId: sourceId } })).toBe(0);
  });

  /**
   * An erasure must not leave the duplicator's id behind (🔒).
   *
   * `duplicatedByUserId` names a person on a model whose erasure previously
   * followed `authorId` alone, so the classification had to grow with the
   * column — which is the whole point of `personal-data.ts` being a map with a
   * test patrolling its edges.
   */
  it("clears the duplicator's id when that person is erased", async () => {
    const other = await prisma.user.create({
      data: { email: "other@example.test", role: "ADMIN" },
    });
    const { duplicateEntry } =
      await import("../../src/services/content/entry-duplicate.service.js");
    const result = await duplicateEntry(sourceId, {}, other.id, rootAccess());
    const copyId = result.entries[0]!.id;

    const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
    await prisma.$transaction(async (tx) => {
      await eraseUserData(tx, { id: other.id, email: other.email, verifiedEmail: other.email });
    });

    const survivor = await prisma.entry.findUniqueOrThrow({ where: { id: copyId } });
    expect(survivor.duplicatedByUserId).toBeNull();
    expect(survivor.duplicatedFromEntryId).toBe(sourceId);
  });
});
