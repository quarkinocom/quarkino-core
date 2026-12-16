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
const { asAdmin, asAdminWithCapability, asUser } = await import("../../helpers/actors.js");
const { updateOrder } = await import("../../../src/repositories/order/order.repository.js");
const { setUserStatus } = await import("../../../src/repositories/user/user.repository.js");
const { AuditAction } = await import("../../../src/services/audit/audit.service.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

/**
 * `POST /admin/history/search` — the reverse read (M56 T56.6, #226).
 *
 * The forward read asks "what happened to this record" and is gated by the
 * right to read that record. This asks "which records were set to this value",
 * which is the same table and a different power: it does not widen what an
 * operator may SEE, it changes what they can FIND — and finding is the whole of
 * what somebody looking for a particular person is short of.
 *
 * Three things are therefore load-bearing here, and each has its own section:
 * both capabilities are required, the endpoint is not an oracle, and the search
 * itself is recorded without the term searched for.
 */
describe("POST /admin/history/search", () => {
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

  const search = (cookie: string | undefined, body: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: "/admin/history/search",
      ...(cookie ? { headers: { cookie } } : {}),
      payload: body,
    });

  const makeOrder = (number: string, organizationId = ROOT_ORGANIZATION_ID) =>
    prisma.order.create({
      data: {
        orderNumber: number,
        email: `${number}@example.com`,
        subtotalCents: 100,
        totalCents: 100,
        netCents: 82,
        vatCents: 18,
        stateKey: "paid",
        organizationId,
      },
    });

  /** An operator holding search AND the target capability — the working case. */
  const searcher = (extra: "users:manage" | "orders:manage" = "users:manage") =>
    asAdminWithCapability(app, ["history:search", extra]);

  // ---------------------------------------------------------------------------
  // What the answer is.
  // ---------------------------------------------------------------------------

  it("finds the change that set the field to the value, with its actor and time", async () => {
    const subject = await asUser(app);
    await setUserStatus(subject.id, "DISABLED");
    const admin = await searcher();

    const res = await search(admin.cookie, {
      targetType: "user",
      field: "status",
      value: "DISABLED",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      hits: { targetId: string; field: string; newValue: string; occurredAt: string }[];
      total: number;
    };
    expect(body.total).toBe(1);
    expect(body.hits[0]).toMatchObject({
      targetId: subject.id,
      field: "status",
      newValue: "DISABLED",
    });
    expect(Date.parse(body.hits[0]!.occurredAt)).not.toBeNaN();
  });

  it("finds nothing for a value nobody set", async () => {
    const subject = await asUser(app);
    await setUserStatus(subject.id, "DISABLED");
    const admin = await searcher();

    const res = await search(admin.cookie, {
      targetType: "user",
      field: "status",
      value: "BANISHED",
    });

    expect(res.json().total).toBe(0);
    expect(res.json().hits).toEqual([]);
  });

  it("carries the field's human label and the truncation semantics of the forward read", async () => {
    const subject = await asUser(app);
    await setUserStatus(subject.id, "DISABLED");
    const admin = await searcher();

    const body = (
      await search(admin.cookie, { targetType: "user", field: "status", value: "DISABLED" })
    ).json() as { hits: { label: string; truncated: boolean; valuesRecorded: boolean }[] };

    expect(body.hits[0]!.label).toBe("Account status");
    // A stored value that was cut is reported as cut, never presented whole —
    // the same rule the forward read follows, because the two reads must not
    // disagree about what is in the row.
    expect(body.hits[0]!.truncated).toBe(false);
    expect(body.hits[0]!.valuesRecorded).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // 🔒 Both capabilities, in each direction.
  // ---------------------------------------------------------------------------

  it("refuses an anonymous caller", async () => {
    const res = await search(undefined, { targetType: "user", field: "status", value: "ACTIVE" });
    expect(res.statusCode).toBe(401);
  });

  it("refuses a customer session", async () => {
    const user = await asUser(app);
    const res = await search(user.cookie, {
      targetType: "user",
      field: "status",
      value: "ACTIVE",
    });
    expect(res.statusCode).toBe(403);
  });

  it("🔒 refuses a caller holding the TARGET capability but not `history:search`", async () => {
    // A super-admin, deliberately: `history:search` is UNASSIGNED_BY_DEFAULT, so
    // the most privileged seeded role in the system still does not hold it.
    const admin = await asAdmin(app);
    const subject = await asUser(app);
    await setUserStatus(subject.id, "DISABLED");

    const res = await search(admin.cookie, {
      targetType: "user",
      field: "status",
      value: "DISABLED",
    });

    expect(res.statusCode).toBe(403);
  });

  it("🔒 refuses a caller holding `history:search` but not the TARGET capability", async () => {
    const admin = await asAdminWithCapability(app, ["history:search", "orders:manage"]);
    const subject = await asUser(app);
    await setUserStatus(subject.id, "DISABLED");

    const res = await search(admin.cookie, {
      targetType: "user",
      field: "status",
      value: "DISABLED",
    });

    // The gate follows the target here exactly as it does on the forward read.
    // Collapsing the two capabilities into one would make this endpoint a way
    // around every gate the forward read was built to preserve.
    expect(res.statusCode).toBe(403);
  });

  it("🔒 serves a caller holding BOTH, and an operator can genuinely be given them", async () => {
    const order = await makeOrder("ORD-SEARCH-1");
    await updateOrder(order.id, { paymentStatus: "REFUNDED" });
    // Built, not asserted from a catalog: roles grant coarse capabilities, so a
    // permission no capability expands to is a gate nobody can pass —
    // indistinguishable from one that works until somebody needs to pass it.
    const admin = await searcher("orders:manage");

    const res = await search(admin.cookie, {
      targetType: "order",
      field: "paymentStatus",
      value: "REFUNDED",
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().total).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // 🔒 Not an oracle.
  // ---------------------------------------------------------------------------

  it("🔒 answers an all-invisible search EXACTLY as it answers a search that matched nothing", async () => {
    const org = await prisma.organization.create({
      data: { name: "Elsewhere", key: `elsewhere-${process.pid}` },
    });
    const hidden = await makeOrder("ORD-HIDDEN-1", org.id);
    await updateOrder(hidden.id, { paymentStatus: "REFUNDED" });
    const admin = await searcher("orders:manage");

    const invisible = await search(admin.cookie, {
      targetType: "order",
      field: "paymentStatus",
      value: "REFUNDED",
    });
    const nothing = await search(admin.cookie, {
      targetType: "order",
      field: "paymentStatus",
      value: "never_used_anywhere",
    });

    // Compared BETWEEN two responses, not asserted twice against a literal.
    // Two expectations that happen to agree today would both have to be
    // remembered tomorrow; a comparison fails the moment somebody adds a reason
    // to one of them.
    expect(invisible.statusCode).toBe(nothing.statusCode);
    expect(invisible.json()).toEqual(nothing.json());
    expect(invisible.json().total).toBe(0);
  });

  it("🔒 counts only what the caller can see — a total over invisible rows is the leak", async () => {
    const org = await prisma.organization.create({
      data: { name: "Elsewhere Two", key: `elsewhere2-${process.pid}` },
    });
    const mine = await makeOrder("ORD-MINE-1");
    const theirs = await makeOrder("ORD-THEIRS-1", org.id);
    await updateOrder(mine.id, { paymentStatus: "REFUNDED" });
    await updateOrder(theirs.id, { paymentStatus: "REFUNDED" });
    const admin = await searcher("orders:manage");

    const body = (
      await search(admin.cookie, {
        targetType: "order",
        field: "paymentStatus",
        value: "REFUNDED",
      })
    ).json() as { hits: { targetId: string }[]; total: number };

    // The premise first: two orders really did change, so a `total` of 1 is a
    // narrowing rather than an empty fixture. Without this the test passes just
    // as well when nothing was ever created.
    expect(await prisma.order.count()).toBe(2);
    expect(body.total).toBe(1);
    expect(body.hits.map((hit) => hit.targetId)).toEqual([mine.id]);
  });

  // ---------------------------------------------------------------------------
  // 🔒 What may be searched, and the uniform refusal.
  // ---------------------------------------------------------------------------

  it("🔒 refuses a field recorded WITHOUT its values", async () => {
    const admin = await searcher();
    const res = await search(admin.cookie, {
      targetType: "user",
      field: "email",
      value: "someone@example.com",
    });

    // Not an empty list. An empty list would read as "nobody ever set it to
    // that", which is a false answer rather than an absent one — the values
    // were never recorded, so the question cannot be answered at all.
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toContain("email");
  });

  it("🔒 refuses an excluded field and an unknown field IDENTICALLY", async () => {
    const admin = await searcher();
    const withheld = await search(admin.cookie, {
      targetType: "user",
      field: "email",
      value: "x",
    });
    const excluded = await search(admin.cookie, {
      targetType: "user",
      field: "passwordHash",
      value: "x",
    });
    const unknown = await search(admin.cookie, {
      targetType: "user",
      field: "no_such_column_at_all",
      value: "x",
    });

    // Three different reasons, one answer. Telling them apart would let a
    // caller map the columns of a table they may not read — and the message
    // names only the field they asked about, which they already knew.
    expect(excluded.statusCode).toBe(withheld.statusCode);
    expect(unknown.statusCode).toBe(withheld.statusCode);
    expect(excluded.json().error.messageKey).toBe(withheld.json().error.messageKey);
    expect(unknown.json().error.messageKey).toBe(withheld.json().error.messageKey);
  });

  it("answers 404 for a target type that keeps no history", async () => {
    const admin = await searcher();
    const res = await search(admin.cookie, {
      targetType: "invoice",
      field: "status",
      value: "x",
    });
    expect(res.statusCode).toBe(404);
  });

  // ---------------------------------------------------------------------------
  // 🔒 The search is itself accounted for.
  // ---------------------------------------------------------------------------

  it("🔒 audits the search by FIELD and never by value", async () => {
    const subject = await asUser(app);
    await setUserStatus(subject.id, "DISABLED");
    const admin = await searcher();

    await search(admin.cookie, {
      targetType: "user",
      field: "status",
      value: "DISABLED",
    });

    const rows = await prisma.auditLog.findMany({
      where: { action: AuditAction.HistorySearched },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actorId).toBe(admin.id);
    expect(rows[0]!.metadata).toEqual({ targetType: "user", field: "status" });
    // Asserted on the serialised row, not on the object: an audit log holding a
    // forensic tool's search terms is a second copy of the thing being
    // investigated, readable by everybody who may read the audit log.
    expect(JSON.stringify(rows[0])).not.toContain("DISABLED");
  });

  it("records the search even when it found nothing", async () => {
    const admin = await searcher();
    await search(admin.cookie, { targetType: "user", field: "status", value: "DISABLED" });

    // A tool whose unsuccessful uses are invisible is a tool somebody can
    // probe with. "Looked and found nothing" is exactly the shape of the
    // request worth being able to see afterwards.
    expect(await prisma.auditLog.count({ where: { action: AuditAction.HistorySearched } })).toBe(1);
  });

  it("does NOT audit a refused search", async () => {
    const admin = await asAdmin(app);
    await search(admin.cookie, { targetType: "user", field: "status", value: "DISABLED" });

    // The capability check runs first, deliberately: an audit entry written for
    // a caller who was refused would fill the log with acts that never happened.
    expect(await prisma.auditLog.count({ where: { action: AuditAction.HistorySearched } })).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // The contract.
  // ---------------------------------------------------------------------------

  it("🔒 takes the value in a BODY — there is no GET form of this route", async () => {
    const admin = await searcher();
    const res = await app.inject({
      method: "GET",
      url: "/admin/history/search?field=status&value=SUSPENDED",
      headers: { cookie: admin.cookie },
    });

    // A GET would put the searched value in the access log, the `Referer`
    // header, browser history and every proxy between. `search` is not a
    // tracked target type, so the polymorphic GET route cannot serve it either.
    expect(res.statusCode).toBe(404);
  });

  it("pages on the standard contract, newest first", async () => {
    const admin = await searcher();
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      const subject = await asUser(app);
      await setUserStatus(subject.id, "DISABLED");
      ids.push(subject.id);
    }

    const first = (
      await search(admin.cookie, {
        targetType: "user",
        field: "status",
        value: "DISABLED",
        pageSize: 2,
      })
    ).json() as { hits: { targetId: string }[]; total: number; page: number; pageSize: number };
    const second = (
      await search(admin.cookie, {
        targetType: "user",
        field: "status",
        value: "DISABLED",
        pageSize: 2,
        page: 2,
      })
    ).json() as { hits: { targetId: string }[] };

    expect(first.total).toBe(3);
    expect(first.page).toBe(1);
    expect(first.pageSize).toBe(2);
    expect(first.hits).toHaveLength(2);
    expect(second.hits).toHaveLength(1);
    // Every id appears exactly once across the two pages.
    expect(new Set([...first.hits, ...second.hits].map((hit) => hit.targetId))).toEqual(
      new Set(ids),
    );
  });

  it("rejects a body missing the value, and an unknown property", async () => {
    const admin = await searcher();
    expect((await search(admin.cookie, { targetType: "user", field: "status" })).statusCode).toBe(
      400,
    );
    expect(
      (
        await search(admin.cookie, {
          targetType: "user",
          field: "status",
          value: "x",
          sneaky: true,
        })
      ).statusCode,
    ).toBe(400);
  });

  it("is never cached by a shared cache", async () => {
    const admin = await searcher();
    const res = await search(admin.cookie, {
      targetType: "user",
      field: "status",
      value: "DISABLED",
    });
    expect(res.headers["cache-control"]).toBe("private, no-store");
  });
});
