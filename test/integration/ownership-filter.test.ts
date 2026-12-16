import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Filtering by who created or owns a row, through the wire (#560).
 *
 * The unit tests prove the contract turns `?createdBy=` into a predicate. What
 * only a real request can prove is the part that matters: that the predicate
 * lands **on top of** the caller's scope and never instead of it, and that a
 * refusal is a refusal rather than an existence oracle.
 *
 * Two properties carry the security of this feature and they pull in opposite
 * directions, which is why both are here:
 *
 * - **Naming somebody else is gated.** Without `supervision:read` it is a 403,
 *   before any query runs. Supervising colleagues is a power, not a convenience.
 * - **Being gated is not the same as being answered.** A supervisor whose own
 *   scope is narrow passes the gate and still gets an **empty page** — never
 *   rows, and never a 403, because a 403 would confirm the rows exist. The
 *   filter narrows and has no means of widening.
 *
 * The organisation cases run against `/admin/orders` rather than `/admin/entries`
 * because that is where the property actually exists: the order list narrows by
 * the acting organisation and the entry list does not. That is not an
 * assumption — it was measured, and the entry list's gap is filed as a defect
 * of its own (see the note above the last describe block).
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { scopedQuery } = await import("../../src/services/authz/scope.js");
const { Prisma } = await import("../../src/generated/prisma/client.js");
const { listEntriesForAdmin } = await import("../../src/services/content/entry-admin.service.js");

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

const uid = () => Math.random().toString(36).slice(2, 10);

async function role(capabilities: string[], level = 30) {
  const created = await prisma.role.create({
    data: { key: `r_${uid()}`, name: "Role", level },
  });
  if (capabilities.length > 0) {
    await prisma.roleCapability.createMany({
      data: capabilities.map((capability) => ({ roleId: created.id, capability })),
    });
  }
  return created.id;
}

/** An admin holding `capabilities` globally — i.e. inside the root organisation. */
async function admin(capabilities: string[]) {
  const user = await prisma.user.create({
    data: { email: `own-${uid()}@x.com`, role: "ADMIN" },
  });
  if (capabilities.length > 0) {
    await prisma.roleAssignment.create({
      data: { userId: user.id, roleId: await role(capabilities) },
    });
  }
  await invalidateUser(user.id);
  return { id: user.id, cookie: `access_token=${app.jwt.sign({ userId: user.id })}` };
}

async function entry(title: string, authorId: string | null, organizationId?: string) {
  return prisma.entry.create({
    data: {
      contentTypeId: typeId,
      title,
      slug: `${title.toLowerCase()}-${uid()}`,
      urlEncode: `${title.toLowerCase()}-${uid()}`,
      data: {},
      authorId,
      ...(organizationId ? { organizationId } : {}),
    },
  });
}

async function order(
  data: { userId?: string; createdByAdminId?: string; organizationId?: string } = {},
) {
  return prisma.order.create({
    data: {
      orderNumber: `O-${uid()}`,
      email: "buyer@example.com",
      currency: "EUR",
      subtotalCents: 1000,
      totalCents: 1000,
      netCents: 820,
      vatCents: 180,
      ...data,
    },
  });
}

/** One request, optionally acting as an organisation. */
const get = (url: string, cookie: string, organizationKey?: string) =>
  app.inject({
    method: "GET",
    url,
    headers: { cookie, ...(organizationKey ? { "x-organization": organizationKey } : {}) },
  });

interface EntryList {
  entries?: { id: string }[];
  total?: number;
}
interface OrderList {
  orders?: { id: string }[];
  total?: number;
}

describe("filtering by author, end to end (#560)", () => {
  it("AC1 — an authorised operator gets exactly that author's rows, total included", async () => {
    const supervisor = await admin(["content:manage", "supervision:read"]);
    const writer = await admin(["content:manage"]);
    const mine = await entry("Mine", writer.id);
    await entry("Theirs", supervisor.id);
    await entry("Nobody", null);

    const res = await get(`/admin/entries?pageSize=50&createdBy=${writer.id}`, supervisor.cookie);
    expect(res.statusCode).toBe(200);
    const body = res.json() as EntryList;
    expect(body.entries?.map((e) => e.id)).toEqual([mine.id]);
    // The total is the assertion that matters: a list filtered after fetching
    // passes on its rows and leaks through its count.
    expect(body.total).toBe(1);
  });

  it("AC9 — 'everything this operator did last week' is ONE request", async () => {
    // The M39 order desk is what motivated this issue, and the shape of the
    // question is the deliverable: one filter, one date range, one request per
    // resource — not a walk through the audit log resolving ids one at a time.
    const supervisor = await admin(["content:manage", "supervision:read"]);
    const operator = await admin(["content:manage"]);
    const recent = await entry("Recent", operator.id);
    const old = await entry("Old", operator.id);
    await prisma.$executeRaw`UPDATE entries SET created_at = '2020-01-01' WHERE id = ${old.id}`;
    await entry("Somebodyelse", supervisor.id);

    const res = await get(
      `/admin/entries?pageSize=50&createdBy=${operator.id}&createdFrom=2026-01-01`,
      supervisor.cookie,
    );
    const body = res.json() as EntryList;
    expect(body.entries?.map((e) => e.id)).toEqual([recent.id]);
    expect(body.total).toBe(1);
  });

  it("AC3 — a list that declares no creator refuses the parameter, rather than ignoring it", async () => {
    // `?createdBy=` is not on the media contract, so strict per-part validation
    // refuses it (#530). The failure mode this rules out is the quiet one: a
    // parameter accepted, dropped, and answered with an unfiltered page.
    const actor = await admin(["media:manage", "supervision:read"]);
    const res = await get(`/admin/media?pageSize=10&createdBy=${actor.id}`, actor.cookie);
    expect(res.statusCode).toBe(400);
  });

  it("🔒 AC6 — naming somebody else without the capability is 403, before any query", async () => {
    const actor = await admin(["content:manage"]);
    const other = await admin(["content:manage"]);
    await entry("Theirs", other.id);

    const refused = await get(`/admin/entries?pageSize=50&createdBy=${other.id}`, actor.cookie);
    expect(refused.statusCode).toBe(403);
    expect((refused.json() as EntryList).entries).toBeUndefined();
  });

  it("🔒 AC6 — naming YOURSELF needs nothing extra: the gate is on naming another", async () => {
    const actor = await admin(["content:manage"]);
    const other = await admin(["content:manage"]);
    const mine = await entry("Mine", actor.id);
    await entry("Theirs", other.id);

    const res = await get(`/admin/entries?pageSize=50&createdBy=${actor.id}`, actor.cookie);
    expect(res.statusCode).toBe(200);
    expect((res.json() as EntryList).entries?.map((e) => e.id)).toEqual([mine.id]);
  });

  it("🔒 AC4 — the filter narrows a scope and cannot widen it", async () => {
    // Constructed as the issue's DoD asks: a caller who would otherwise see
    // NOTHING. The scope is an `:own` grant over rows they did not write, so
    // the only way the filter could produce one is by replacing the scope
    // rather than being ANDed with it.
    //
    // Built at the SERVICE, and it is no longer a limitation — it is a choice
    // about what THIS scenario isolates. An `:own` suffix IS persistable now
    // (#989 added `role_capabilities.scope`), and the end-to-end witness lives
    // in `scoped-grants.test.ts`, which proves the same narrowing through the
    // wire. Constructing the scope here keeps this test on its own subject: the
    // FILTER, and the fact that it is ANDed with a scope rather than replacing
    // one. Everything below the route hook is real: the real contract, the real
    // service, the real repository, the real database.
    //
    // (This comment used to say the suffix "cannot be persisted through the
    // coarse capability layer today ... until T33.2c lands", and T33.2c is #136
    // and was already closed — so a reader checking it concluded the limitation
    // had been lifted, with nothing to tell them otherwise. That mismatch is
    // what #989 was filed for.)
    const actor = await admin(["content:manage"]);
    const other = await admin(["content:manage"]);
    const theirs = await entry("Theirs", other.id);
    await entry("Alsotheirs", other.id);

    const scope = scopedQuery(
      ["content.*.list:own"],
      "content.*.list",
      "authorId",
      Prisma.raw(`"author_id"`),
      actor.id,
    );
    expect(scope.scope).toBe("own");

    const unfiltered = await listEntriesForAdmin({ pageSize: 50 }, scope);
    expect(unfiltered.total, "the premise: this caller sees nothing at all").toBe(0);

    // Now ask for rows that certainly exist and certainly are not theirs.
    const filtered = await listEntriesForAdmin({ pageSize: 50, createdBy: other.id }, scope);
    expect(filtered.entries).toEqual([]);
    expect(filtered.total).toBe(0);
    // And by id, which is the same oracle one axis over (#558 AC6).
    const byId = await listEntriesForAdmin({ pageSize: 50, ids: theirs.id }, scope);
    expect(byId.entries).toEqual([]);
    expect(byId.total).toBe(0);
  });

  it("AC8 — ownership, an id set and a date range compose into one predicate", async () => {
    const supervisor = await admin(["content:manage", "supervision:read"]);
    const writer = await admin(["content:manage"]);
    const wanted = await entry("Wanted", writer.id);
    const alsoTheirs = await entry("Alsotheirs", writer.id);
    await entry("Somebodyelse", supervisor.id);

    const res = await get(
      `/admin/entries?pageSize=50&createdBy=${writer.id}&notIds=${alsoTheirs.id}&createdFrom=2026-01-01`,
      supervisor.cookie,
    );
    const body = res.json() as EntryList;
    expect(body.entries?.map((e) => e.id)).toEqual([wanted.id]);
    expect(body.total).toBe(1);
  });
});

describe("creator and owner are different people (#560 AC2)", () => {
  it("the order desk tells the operator apart from the customer", async () => {
    // `Order` is the one model where the two genuinely differ, and this is the
    // fixture that proves the parameters are not aliases for each other: the
    // operator who keyed the order in is not the customer who owns it.
    const supervisor = await admin(["orders:manage", "supervision:read"]);
    const operator = await admin(["order_desk:manage"]);
    const customer = await prisma.user.create({
      data: { email: `cust-${uid()}@x.com`, role: "CUSTOMER" },
    });

    const keyedIn = await order({ userId: customer.id, createdByAdminId: operator.id });
    const selfServe = await order({ userId: customer.id });
    await order({ createdByAdminId: operator.id });

    // By CREATOR and owner together: what this operator keyed in FOR this
    // customer — one of the customer's two.
    const byCreator = await get(
      `/admin/orders?pageSize=50&createdBy=${operator.id}&ownerId=${customer.id}`,
      supervisor.cookie,
    );
    expect((byCreator.json() as OrderList).orders?.map((o) => o.id)).toEqual([keyedIn.id]);

    // By OWNER alone: both of the customer's, including the one they placed
    // themselves. Authorship did not decide membership — ownership did.
    const byOwner = await get(
      `/admin/orders?pageSize=50&ownerId=${customer.id}`,
      supervisor.cookie,
    );
    const ownerBody = byOwner.json() as OrderList;
    expect(ownerBody.orders?.map((o) => o.id).sort()).toEqual([keyedIn.id, selfServe.id].sort());
    expect(ownerBody.total).toBe(2);
  });
});

describe("the supervisory power stops at the organisation boundary (#560)", () => {
  it("🔒 AC5 — a row in an organisation the caller cannot read is indistinguishable from none", async () => {
    // The oracle test, and the only form of it that means anything: the two
    // answers are COMPARED. Asserting "both are empty" passes even when they
    // differ in a total, a header or an error shape — and a difference is all
    // an attacker needs to enumerate what exists.
    const supervisor = await admin(["orders:manage", "supervision:read"]);
    const outsider = await admin(["order_desk:manage"]);
    const beta = await prisma.organization.create({
      data: { key: `beta-${uid()}`, name: "Beta" },
    });
    // A real row, keyed in by a real person, in an organisation the supervisor
    // is not acting in.
    await order({ createdByAdminId: outsider.id, organizationId: beta.id });

    const real = await get(`/admin/orders?pageSize=50&createdBy=${outsider.id}`, supervisor.cookie);
    const imaginary = await get(
      `/admin/orders?pageSize=50&createdBy=usr_no_such_account_at_all`,
      supervisor.cookie,
    );

    expect(real.statusCode).toBe(imaginary.statusCode);
    expect(real.statusCode).toBe(200);
    expect(real.json()).toEqual(imaginary.json());
    expect((real.json() as OrderList).total).toBe(0);
  });

  it("🔒 AC7 — the capability reaches only the acting organisation, not every one", async () => {
    // Holding the capability does not widen which organisation the caller acts
    // in: the narrowing still applies underneath, so the same request answers
    // differently in two contexts and never leaks across them.
    const actor = await admin([]);
    const operator = await admin([]);
    const alpha = await prisma.organization.create({
      data: { key: `alpha-${uid()}`, name: "Alpha" },
    });
    const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
    const roleId = await role(["orders:manage", "supervision:read"]);
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: alpha.id, status: "ACTIVE", roleId },
    });
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: beta.id, status: "ACTIVE", roleId },
    });
    const inAlpha = await order({ createdByAdminId: operator.id, organizationId: alpha.id });
    const inBeta = await order({ createdByAdminId: operator.id, organizationId: beta.id });

    const fromAlpha = await get(
      `/admin/orders?pageSize=50&createdBy=${operator.id}`,
      actor.cookie,
      alpha.key,
    );
    expect((fromAlpha.json() as OrderList).orders?.map((o) => o.id)).toEqual([inAlpha.id]);

    const fromBeta = await get(
      `/admin/orders?pageSize=50&createdBy=${operator.id}`,
      actor.cookie,
      beta.key,
    );
    // Same actor, same capability, same filter — a different answer, because
    // the organisation still decides.
    expect((fromBeta.json() as OrderList).orders?.map((o) => o.id)).toEqual([inBeta.id]);
  });
});

/**
 * The same property, on the entry list (#679).
 *
 * Measured while writing AC5 above: an admin acting as one organisation was
 * served, and counted, entries belonging to another. `getEntries` called
 * `scopedQuery` with five arguments, and the omitted sixth is not a default —
 * it declares that the caller reads every organisation.
 *
 * The exemption in `organization-scope-reads.test.ts` claimed "the admin route
 * narrows through those". It did not. That is the expensive kind of wrong: a
 * written exemption is the one hole a fail-closed registry cannot see through,
 * because it reads as a considered decision and the next reader stops checking.
 * It is deleted rather than amended.
 *
 * Both directions are pinned here. Narrowing an admin list is one line, and the
 * line next to it is a root administrator losing sight of the instance — which
 * would be a worse bug than the one being fixed.
 */
describe("the entry list stops at the organisation boundary too (#679)", () => {
  it("🔒 does not serve, or count, another organisation's entries", async () => {
    const actor = await admin([]);
    const alpha = await prisma.organization.create({
      data: { key: `alpha-${uid()}`, name: "Alpha" },
    });
    const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
    await prisma.membership.create({
      data: {
        userId: actor.id,
        organizationId: alpha.id,
        status: "ACTIVE",
        roleId: await role(["content:manage"]),
      },
    });
    await invalidateUser(actor.id);
    const mine = await entry("Mine", null, alpha.id);
    await entry("Hidden", null, beta.id);

    const res = await get("/admin/entries?pageSize=50", actor.cookie, alpha.key);
    const body = res.json() as EntryList;
    expect(body.entries?.map((e) => e.id)).toEqual([mine.id]);
    // The count as well as the rows: a `total` that includes what the caller
    // cannot fetch is the same disclosure one axis over.
    expect(body.total).toBe(1);
  });

  it("🔒 the same narrowing reaches the FTS branch, which builds its own query", async () => {
    // `?q=` is raw SQL and takes `scope.sql`, not the Prisma fragment — the
    // exact shape that dropped the record-level scope once before (T33.3a). A
    // narrowing that stops applying when somebody types in the search box is
    // not a narrowing.
    const actor = await admin([]);
    const alpha = await prisma.organization.create({
      data: { key: `alpha-${uid()}`, name: "Alpha" },
    });
    const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
    await prisma.membership.create({
      data: {
        userId: actor.id,
        organizationId: alpha.id,
        status: "ACTIVE",
        roleId: await role(["content:manage"]),
      },
    });
    await invalidateUser(actor.id);
    const mine = await entry("Zephyr", null, alpha.id);
    await entry("Zephyrhidden", null, beta.id);

    const res = await get("/admin/entries?pageSize=50&q=zephyr", actor.cookie, alpha.key);
    const body = res.json() as EntryList;
    expect(body.entries?.map((e) => e.id)).toEqual([mine.id]);
    expect(body.total).toBe(1);
  });

  it("a cross-organisation grant still sees the whole instance", async () => {
    // The other half, and the reason this is a task rather than a keystroke.
    // `orgScopeFor` answers `all_orgs` for a holder of the `:all_orgs` form and
    // `whereForOrg` then contributes nothing — so the fix must be invisible to
    // a root administrator. If this regresses, somebody who could see the
    // instance yesterday cannot today.
    const actor = await admin([]);
    const alpha = await prisma.organization.create({
      data: { key: `alpha-${uid()}`, name: "Alpha" },
    });
    const beta = await prisma.organization.create({ data: { key: `beta-${uid()}`, name: "Beta" } });
    const roleId = await role(["content:manage"]);
    await prisma.membership.create({
      data: { userId: actor.id, organizationId: alpha.id, status: "ACTIVE", roleId },
    });
    await invalidateUser(actor.id);

    const inAlpha = await entry("Mine", null, alpha.id);
    const inBeta = await entry("Theirs", null, beta.id);

    // Proved at the service for the reason AC4 above gives: it keeps this
    // scenario on the read path rather than on the grant layer. The
    // cross-organisation suffix IS grantable since #989 —
    // `scoped-grants.test.ts` S4 resolves one from a real role — and the scope
    // object here is the real one `scopedQuery` builds, with the real read path
    // below it.
    // ONE suffix, not two: `parseGrant` splits on the last colon, so
    // `:all:all_orgs` would leave `content.*.list:all` as the permission and
    // match nothing. The cross-organisation form is the suffix on its own.
    const wide = scopedQuery(
      ["content.*.list:all_orgs"],
      "content.*.list",
      "authorId",
      Prisma.raw(`"author_id"`),
      actor.id,
      alpha.id,
    );
    expect(wide.orgScope, "the premise: this grant reaches every organisation").toBe("all_orgs");

    const result = await listEntriesForAdmin({ pageSize: 50 }, wide);
    expect(result.entries.map((e) => e.id).sort()).toEqual([inAlpha.id, inBeta.id].sort());
    expect(result.total).toBe(2);
  });
});
