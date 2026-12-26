import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, asOperatorIn, giveSystemRole } from "../../helpers/actors.js";
import { expectRowCount } from "../../helpers/round-trip.js";

/**
 * T30.64 — the audit log's read endpoint (#633).
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-audit.test.ts` (T4.15) proves that a deactivation, a
 * setting create and a role change each record one row with actor, action and
 * target; the date-range bound; the refusal of an undeclared sort; that the
 * trail names the actor rather than only their id (#545); the tombstone once
 * that actor is erased; newest-first ordering with action and targetType
 * filters; pagination; and the 401/403 pair.
 *
 * This file adds the half of AC 2 that has no natural home in a service test:
 * that the surface is APPEND-ONLY, which is a statement about the routes that
 * do not exist.
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");

const BASE = "/admin/audit-logs";

describe("admin audit log (T30.64)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(async () => {
    await resetDatabase();
    vi.clearAllMocks();
  });

  async function superAdmin(): Promise<string> {
    const user = await prisma.user.create({
      data: { email: `sa-${Math.random().toString(36).slice(2)}@x.co`, role: "ADMIN" },
    });
    await giveSystemRole(user.id, "super_admin");
    return `access_token=${app.jwt.sign({ userId: user.id })}`;
  }
  const outsider = () => asAdminWithCapability(app, ["media:manage"] as never);

  const seedEntry = (over: Record<string, unknown> = {}) =>
    prisma.auditLog.create({
      data: {
        action: "user.deactivate",
        targetType: "user",
        targetId: "some-id",
        metadata: {},
        ...over,
      },
    });

  describe("GET /admin/audit-logs/ — another organisation's trail (#1113)", () => {
    // Every organisation's rows went to any operator holding `audit.list`,
    // acting anywhere: an operator in A read B's actions, targets and metadata.
    // T33.5a's reason — the audit log belongs to the INSTANCE, so nobody it
    // records can filter themselves out — is about the root's view, and that
    // view is asserted here too, unchanged.
    async function twoOrganizations() {
      const tag = Math.random().toString(36).slice(2, 8);
      const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
      const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
      return { a, b };
    }
    const read = async (headers: Record<string, string>) => {
      const res = await app.inject({ method: "GET", url: `${BASE}/`, headers });
      expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
      return res.json() as { logs: { action: string }[]; total: number };
    };

    it("🔴 a tenant reads its own rows and not another's; the root still reads every row", async () => {
      const { a, b } = await twoOrganizations();
      await seedEntry({ action: "a.own_action", organizationId: a.id });
      await seedEntry({ action: "b.secret_action", organizationId: b.id, targetId: "B-ORDER" });
      const tenant = await asOperatorIn(app, a, ["audit:read"]);

      const theirs = await read(tenant.headers);
      expect([theirs.total, theirs.logs.map((l) => l.action)]).toEqual([1, ["a.own_action"]]);

      const root = await read({ cookie: await superAdmin() });
      expect(root.logs.map((l) => l.action).sort()).toEqual(["a.own_action", "b.secret_action"]);
    });

    it("🔴 an act done in A is filed in A — and so appears in A's own log", async () => {
      // The other half, without which the narrowing above would leave a tenant
      // an empty log: every row used to default to the root organisation. The
      // row now takes the organisation the request acts in (the auth guard puts
      // it in the request context), so this goes through the real hook with a
      // real audited act rather than a seeded row.
      const { a } = await twoOrganizations();
      // A link is made only for an order whose state can still be paid (#348).
      await seedOrderWorkflowForTest();
      const { createOrder } = await import("../../../src/repositories/order/order.repository.js");
      const order = await createOrder({
        organizationId: a.id,
        userId: null,
        email: "buyer@example.test",
        subtotalCents: 1000,
        discountCents: 0,
        shippingCents: 0,
        totalCents: 1000,
        netCents: 820,
        vatCents: 180,
        shippingVatInclusive: true,
        giftPackaging: false,
        deliveryType: "HOME_DELIVERY",
        lines: [{ title: "Bag", reference: "REF-1", unitPriceCents: 1000 }],
      });
      const operator = await asOperatorIn(app, a, [
        "order_desk:manage",
        "orders:manage",
        "audit:read",
      ]);
      const minted = await app.inject({
        method: "POST",
        url: `/admin/orders/${order.id}/payment-links`,
        headers: operator.headers,
        payload: {},
      });
      expect(minted.statusCode, minted.body.slice(0, 200)).toBe(201);

      const row = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: order.id, action: "payment_link.minted" },
      });
      expect(row.organizationId).toBe(a.id);
      expect((await read(operator.headers)).logs.map((l) => l.action)).toContain(
        "payment_link.minted",
      );
    });
  });

  describe("GET /admin/audit-logs/ — reading the trail", () => {
    it("S1 200 — 🔴 there is no write endpoint on this surface (AC2)", async () => {
      // AC 2: "The audit log is append-only through the API: there is no write
      // endpoint." That is a claim about routes that do not exist, so it is
      // asserted the only way such a claim can be: by asking for each of them
      // as the most privileged actor available and getting 404 — route not
      // found — rather than 401 or 403, which would mean the route exists and
      // is merely guarded.
      //
      // Written as an enumeration so that adding a write route to this file
      // fails here rather than being noticed in review.
      const cookie = await superAdmin();
      const entry = await seedEntry();

      for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
        for (const url of [`${BASE}/`, `${BASE}/${entry.id}`]) {
          const res = await app.inject({ method, url, headers: { cookie }, payload: {} });
          expect(
            res.statusCode,
            `${method} ${url} answered ${res.statusCode}; a write route on the audit log would be a way to edit the record of what happened`,
          ).toBe(404);
        }
      }
      // And the row is still there, which is the point of all of it.
      await expectRowCount("auditLog", { id: entry.id }, 1);
    });

    it("S2 200 — the trail reads back, newest first", async () => {
      const cookie = await superAdmin();
      const older = await seedEntry({ action: "user.deactivate" });
      const newer = await seedEntry({ action: "setting.create" });

      const res = await app.inject({ method: "GET", url: `${BASE}/`, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { logs: { id: string }[]; total: number };
      expect(body.total).toBe(2);
      expect(body.logs.map((l) => l.id)).toEqual([newer.id, older.id]);
    });

    it("S2b 200 — an entry's metadata reaches the reader (#949)", async () => {
      // 🔴 It did not. `metadata` was declared as a union `type` array with no
      // `properties` and no `additionalProperties`, so fast-json-stringify had
      // nothing to write for an object and emitted `{}` — for every row, on the
      // two endpoints that exist to read the trail. The column was written
      // correctly the whole time and nothing that reads it could see it.
      //
      // The assertion is the CONTENTS, not the key's presence: `metadata: {}`
      // has the key.
      const cookie = await superAdmin();
      await seedEntry({ action: "user.update", metadata: { field: "email", version: 3 } });

      const res = await app.inject({ method: "GET", url: `${BASE}/`, headers: { cookie } });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { logs: { metadata: unknown }[] };
      expect(body.logs[0]!.metadata).toEqual({ field: "email", version: 3 });
    });

    it("S2c 200 — and the values that are not objects survive too (#949)", async () => {
      // The spelling was measured rather than chosen. `{ type: "object",
      // additionalProperties: true }` — the obvious repair — turns `null` into
      // `{}`, an array into `{"0":…}` and a string into a map of its
      // characters; `{ type: ["object","null"], additionalProperties: true }`
      // THROWS on a scalar, which is a 500 raised after the handler returned.
      // `{}` is the only declaration that round-trips what this column holds,
      // and these rows are that claim under test.
      const cookie = await superAdmin();
      await seedEntry({ action: "a.null", metadata: undefined });
      await seedEntry({ action: "a.array", metadata: [1, 2, 3] });
      await seedEntry({ action: "a.scalar", metadata: "just a string" });

      const res = await app.inject({
        method: "GET",
        url: `${BASE}/?pageSize=10`,
        headers: { cookie },
      });
      const byAction = new Map(
        (res.json() as { logs: { action: string; metadata: unknown }[] }).logs.map((l) => [
          l.action,
          l.metadata,
        ]),
      );
      expect(byAction.get("a.array")).toEqual([1, 2, 3]);
      expect(byAction.get("a.scalar")).toBe("just a string");
      expect(byAction.get("a.null")).toBeNull();
    });

    it("S3 400 — a page size beyond the declared maximum is refused, not clamped", async () => {
      const cookie = await superAdmin();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/?pageSize=100000`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(400);
    });

    it("S4 403 — an admin without the audit capability (AC2)", async () => {
      // The second half of AC 2 — "readable only with the documented
      // capability". Asserted with an admin who holds a real capability that is
      // simply a different one, so the 403 is about `audit.list` and not about
      // being unprivileged in general.
      const other = await outsider();
      await seedEntry();
      const res = await app.inject({
        method: "GET",
        url: `${BASE}/`,
        headers: { cookie: other.cookie! },
      });
      expect(res.statusCode).toBe(403);
    });

    it("S5 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/` });
      expect(res.statusCode).toBe(401);
    });
  });
});
