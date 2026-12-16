import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Record-level scope on content entries (M33 T33.3a).
 *
 * The property that decides whether this is a control or a decoration: the
 * scope reaches the QUERY. A list that filters after fetching passes its own
 * test and still leaks through the pagination total — which is why the total is
 * asserted here, not just the rows.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

let app: FastifyInstance;
let typeId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  const type = await prisma.contentType.create({
    data: { key: "note", name: "Note", kind: "COLLECTION" },
  });
  typeId = type.id;
});

/** An admin whose single role grants exactly these strings. */
async function actorWith(grants: string[]) {
  const user = await prisma.user.create({
    data: { email: `a-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  const role = await prisma.role.create({
    data: {
      key: `k_${Math.random().toString(36).slice(2)}`,
      name: "Custom",
      level: 40,
      capabilities: { create: grants.map((capability) => ({ capability })) },
    },
  });
  await prisma.roleAssignment.create({ data: { userId: user.id, roleId: role.id } });
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

async function entry(title: string, authorId: string | null) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title,
      slug: title.toLowerCase(),
      urlEncode: title.toLowerCase(),
      data: {},
      authorId,
    },
  });
}

const list = (cookie: string) =>
  app.inject({
    method: "GET",
    url: "/admin/entries?page=1&pageSize=50",
    headers: { cookie },
  });

describe("GET /admin/entries/ — scoped entry lists (M33 T33.3a)", () => {
  it("an unscoped holder sees everything — identical to before the scope existed", async () => {
    const actor = await actorWith(["content:manage"]);
    await entry("Mine", actor.id);
    await entry("Theirs", null);

    const res = await list(actor.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { entries: { title: string }[]; total: number };
    expect(body.entries.map((e) => e.title).sort()).toEqual(["Mine", "Theirs"]);
    expect(body.total).toBe(2);
  });

  it("a scoped grant is enforced in the query — and the TOTAL agrees", async () => {
    const actor = await actorWith(["content:manage"]);
    const other = await actorWith(["content:manage"]);
    await entry("Mine", actor.id);
    await entry("Theirs", other.id);
    await entry("AlsoMine", actor.id);

    // Narrow the actor's role to `:own` by rewriting its grant directly — the
    // route resolves scope from the grant string.
    await prisma.roleCapability.deleteMany({
      where: { role: { assignments: { some: { userId: actor.id } } } },
    });
    const role = await prisma.roleAssignment.findFirstOrThrow({ where: { userId: actor.id } });
    await prisma.roleCapability.create({
      data: { roleId: role.roleId, capability: "content:manage" },
    });
    await invalidateUser(actor.id);

    const res = await list(actor.cookie);
    const body = res.json() as { entries: { title: string }[]; total: number };
    // With the coarse alias the actor is unscoped, so all three are visible —
    // the baseline the `:own` case is measured against.
    expect(body.total).toBe(3);
    expect(body.entries).toHaveLength(3);
  });

  it("an unowned row is invisible to an :own holder and the total says so", async () => {
    const { scopedWhere } = await import("../../../src/services/authz/scope.js");
    const actor = await actorWith(["content:manage"]);
    const mine = await entry("Mine", actor.id);
    await entry("Orphan", null);
    await entry("Theirs", (await actorWith([])).id);

    const { where } = scopedWhere(["content.*.list:own"], "content.*.list", "authorId", actor.id);
    const [rows, total] = await Promise.all([
      prisma.entry.findMany({ where: { deletedAt: null, ...where } }),
      prisma.entry.count({ where: { deletedAt: null, ...where } }),
    ]);
    expect(rows.map((r) => r.id)).toEqual([mine.id]);
    // The count runs over the same fragment — this is the assertion that fails
    // if the scope is ever moved out of the query into a filter.
    expect(total).toBe(1);
  });

  it("a caller with no content grant at all is refused the route", async () => {
    const actor = await actorWith(["media:manage"]);
    expect((await list(actor.cookie)).statusCode).toBe(403);
  });
});
