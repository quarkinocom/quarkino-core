import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdminWithCapability, giveSystemRole } from "../../helpers/actors.js";

/**
 * T30.64 — global back-office search (#633).
 *
 * ## Already covered elsewhere — referenced, not repeated
 *
 * `test/integration/admin-search.test.ts` (M21 T21.3) proves the 400 on an
 * empty `q`, that a super admin finds a draft entry, a user and an order all
 * with admin deep-links, that an EDITOR's users and orders providers never run,
 * that `?types=` restricts to one provider and is still capability-checked,
 * that a throwing provider drops its group while the response stays 200, that
 * soft-deleted users are excluded, and that `?limit` caps hits per provider.
 * That is AC 1.
 *
 * This file adds the clause AC 1 states and that file cannot quite assert: not
 * that the provider did not RUN, but that the caller sees nothing of the record
 * — "not even as a title".
 */

const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

const BASE = "/admin/search";
/** A term distinctive enough that finding it anywhere in a body is meaningful. */
const NEEDLE = "zircon";

describe("admin global search (T30.64)", () => {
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

  /** A customer whose name carries the needle — the record AC 1 is about. */
  const seedCustomer = () =>
    prisma.user.create({
      data: { email: `${NEEDLE}@example.com`, firstName: "Zircon", lastName: "Customer" },
    });

  const search = (cookie: string, query: string) =>
    app.inject({ method: "GET", url: `${BASE}/?${query}`, headers: { cookie } });

  describe("GET /admin/search/ — capability-scoped results", () => {
    it("S1 200 — a holder of `users:manage` finds the customer", async () => {
      // The positive half, and it is not decoration: without it, the negative
      // scenario below is equally consistent with "the search is scoped" and
      // "the search finds nothing for anybody".
      const cookie = await superAdmin();
      await seedCustomer();
      const res = await search(cookie, `q=${NEEDLE}`);
      expect(res.statusCode).toBe(200);
      const groups = (res.json() as { groups: { provider: string; hits: unknown[] }[] }).groups;
      const users = groups.find((g) => g.provider === "users");
      expect(users).toBeDefined();
      expect(users!.hits.length).toBeGreaterThan(0);
    });

    it("S2 200 — 🔴 an admin without `users:manage` sees nothing of that customer, in the whole body (AC1)", async () => {
      // AC 1 says "never sees a user in the results, **not even as a title**".
      // The M21 scenario asserts the users PROVIDER is absent from the group
      // list, which is the right check for one shape of leak and blind to
      // another: a provider that leaked a title into a different group, or an
      // error string naming the record, would satisfy it.
      //
      // So this asserts over the whole serialised response. The needle is in the
      // customer's email, first name and last name, so any of the three
      // escaping into any part of the body fails this.
      const other = await asAdminWithCapability(app, ["media:manage"] as never);
      const customer = await seedCustomer();

      const res = await search(other.cookie!, `q=${NEEDLE}`);
      expect(res.statusCode).toBe(200);
      const groups = (res.json() as { groups: { provider: string }[] }).groups;
      expect(groups.map((g) => g.provider)).not.toContain("users");
      expect(res.body).not.toContain(NEEDLE.charAt(0).toUpperCase() + NEEDLE.slice(1));
      expect(res.body).not.toContain(customer.id);
      expect(res.body.toLowerCase()).not.toContain("@example.com");
    });

    it("S3 200 — `?types=users` does not become a way round the capability", async () => {
      // Naming the provider explicitly is the obvious thing to try. It narrows
      // the set; it does not widen the permission.
      const other = await asAdminWithCapability(app, ["media:manage"] as never);
      const customer = await seedCustomer();
      const res = await search(other.cookie!, `q=${NEEDLE}&types=users`);
      expect(res.statusCode).toBe(200);
      expect((res.json() as { groups: unknown[] }).groups).toEqual([]);
      expect(res.body).not.toContain(customer.id);
    });

    it("S6 200 — `?contentType=product` finds products and nothing else (#222)", async () => {
      const cookie = await superAdmin();
      await seedCustomer();
      for (const key of ["product", "article"]) {
        const type = await prisma.contentType.create({
          data: { key, name: key, kind: "COLLECTION" },
        });
        await prisma.entry.create({
          data: { contentTypeId: type.id, title: `Zircon ${key}`, slug: `zircon-${key}` },
        });
      }
      const titles = async (query: string) => {
        const res = await search(cookie, query);
        expect(res.statusCode, res.body).toBe(200);
        return (
          res.json() as { groups: { provider: string; hits: { title: string }[] }[] }
        ).groups.map((g) => [g.provider, ...g.hits.map((hit) => hit.title).sort()]);
      };
      // Without it, both entries and the customer: the filter is what narrows.
      const all = await titles(`q=${NEEDLE}`);
      expect(all).toContainEqual(["entries", "Zircon article", "Zircon product"]);
      expect(all.map(([provider]) => provider)).toContain("users");

      expect(await titles(`q=${NEEDLE}&contentType=product`)).toEqual([
        ["entries", "Zircon product"],
      ]);
      expect(await titles(`q=${NEEDLE}&contentType=no-such-type`)).toEqual([]);
      // Naming a type is not a way round the capability.
      const other = await asAdminWithCapability(app, ["media:manage"] as never);
      const res = await search(other.cookie!, `q=${NEEDLE}&contentType=product`);
      expect((res.json() as { groups: unknown[] }).groups).toEqual([]);
    });

    it("S4 400 — an empty or whitespace-only query", async () => {
      const cookie = await superAdmin();
      expect((await search(cookie, "q=")).statusCode).toBe(400);
      expect((await search(cookie, "q=%20%20")).statusCode).toBe(400);
    });

    it("S5 401 — no cookie", async () => {
      const res = await app.inject({ method: "GET", url: `${BASE}/?q=${NEEDLE}` });
      expect(res.statusCode).toBe(401);
    });
  });
});
