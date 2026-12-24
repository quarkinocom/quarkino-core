import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";
import {
  asAdmin,
  asAdminWithCapability,
  asOperatorIn,
  asUser,
  ensureSystemRole,
} from "../../helpers/actors.js";

vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

/**
 * `/admin/people` (#222): the people of the organisation an operator is acting
 * in, the same whoever asks, and `/admin/users` closed to whoever does not speak
 * for the instance. Who counts as an organisation's is
 * `test/integration/person-reach.test.ts`.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app.close());

type Org = { id: string; key: string };
let shop: Org;
let other: Org;
let n = 0;
const next = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(n += 1)}`;
beforeEach(async () => {
  await resetDatabase();
  shop = await prisma.organization.create({ data: { key: next("shop"), name: "Shop" } });
  other = await prisma.organization.create({ data: { key: next("other"), name: "Other" } });
});

const day = (d: number) => new Date(Date.UTC(2026, 2, d));
/** The account's own details are recognisable, so none can hide in an answer. */
const person = (firstName: string, lastName: string) =>
  prisma.user.create({
    data: {
      email: `${next("secret")}@account.test`,
      phone: `+3999${(n += 1)}`,
      firstName,
      lastName,
      locale: "fr",
      createdAt: new Date("2019-01-02T03:04:05Z"),
      lastLoginAt: new Date("2026-05-06T07:08:09Z"),
      emailVerifiedAt: new Date("2020-02-03T04:05:06Z"),
    },
  });
const order = (org: Org, userId: string, at: Date, email: string) =>
  prisma.order.create({
    data: {
      organizationId: org.id,
      orderNumber: next("O"),
      userId,
      email,
      createdAt: at,
      customerActedAt: at,
      subtotalCents: 0,
      totalCents: 0,
      netCents: 0,
      vatCents: 0,
    },
  });
type Row = { id: string; firstName: string | null; relations: { key: string }[] };
/** Operators are members, and so among the people: set aside whoever is only that. */
const customers = (body: unknown) =>
  (body as { people: Row[] }).people.filter((row) =>
    row.relations.some((relation) => relation.key !== "kernel.members"),
  );
const get = (url: string, headers: Record<string, string>) =>
  app.inject({ method: "GET", url, headers });

describe("GET /admin/people", () => {
  it("answers who, since when, by what, and nothing of the account", async () => {
    const sara = await person("Sara", "Bruni");
    await order(shop, sara.id, day(1), "first@order.test");
    await order(shop, sara.id, day(9), "newest@order.test");
    await order(other, sara.id, day(20), "elsewhere@order.test");
    const { headers } = await asOperatorIn(app, shop, ["users:manage", "orders:manage"]);

    const res = await get("/admin/people", headers);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ total: 2, page: 1 });
    expect(customers(res.json())).toEqual([
      {
        id: sara.id,
        firstName: "Sara",
        lastName: "Bruni",
        email: "newest@order.test",
        phone: null,
        firstRelationAt: day(1).toISOString(),
        lastRelationAt: day(9).toISOString(),
        relations: [
          {
            key: "commerce.orders",
            firstAt: day(1).toISOString(),
            lastAt: day(9).toISOString(),
          },
        ],
        summaries: { "commerce.orders": { count: 2 } },
      },
    ]);

    const one = await get(`/admin/people/${sara.id}`, headers);
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json().person.summaries["commerce.orders"].count).toBe(2);
    for (const hidden of [sara.email!, sara.phone!, "2019-", "2026-05-06", "2020-", "elsewhere"]) {
      expect(res.body, hidden).not.toContain(hidden);
      expect(one.body, hidden).not.toContain(hidden);
    }
    // What a person's wallet holds is the instance's, not this shop's.
    expect(one.json().person.summaries).not.toHaveProperty(["wallet.balances"]);
  });

  it("🔒 is the same for the instance's own operator acting there", async () => {
    const sara = await person("Sara", "Bruni");
    await order(shop, sara.id, day(1), "s@order.test");
    await person("Nobody", "Here");
    const tenant = await asOperatorIn(app, shop, ["users:manage", "orders:manage"]);
    // Speaks for the instance: the permission reaches every organisation.
    const instance = (
      await asOperatorIn(app, shop, ["users:manage@all_orgs", "orders:manage@all_orgs"])
    ).headers;
    const admin = await asAdmin(app);
    expect((await get("/admin/users", instance)).statusCode).toBe(200);
    for (const url of ["/admin/people", `/admin/people/${sara.id}`]) {
      const [theirs, ours] = [await get(url, tenant.headers), await get(url, instance)];
      expect(ours.statusCode, ours.body).toBe(200);
      expect(ours.json()).toEqual(theirs.json());
    }
    // In the instance's own organisation it is that one's customers, not every account.
    const atHome = await get("/admin/people", { cookie: admin.cookie! });
    expect(atHome.json().total).toBe(0);
    await order({ id: ROOT_ORGANIZATION_ID, key: "root" }, sara.id, day(3), "r@order.test");
    expect((await get("/admin/people", { cookie: admin.cookie! })).json().total).toBe(1);
  });

  it("🔴 a stranger's address answers exactly as one nobody has, in a search and by id", async () => {
    const stranger = await person("Omar", "Said");
    await order(other, stranger.id, day(1), "omar@order.test");
    const { headers } = await asOperatorIn(app, shop, ["users:manage"]);
    const search = (q: string) => get(`/admin/people?q=${encodeURIComponent(q)}`, headers);
    const none = await search("nobody@nowhere.test");
    for (const q of [stranger.email!, stranger.phone!, "omar@order.test", "Omar", "%", "_"]) {
      const res = await search(q);
      expect(res.statusCode).toBe(200);
      expect(res.body, q).toBe(none.body);
    }
    // Known here too, their account's address still confirms nothing.
    await order(shop, stranger.id, day(2), "typed@order.test");
    expect((await search(stranger.email!)).body).toBe(none.body);
    expect((await search(stranger.phone!)).body).toBe(none.body);
    expect((await search("TYPED@order")).json().people[0].id).toBe(stranger.id);
    expect((await search("omar sa")).json().people[0].id).toBe(stranger.id);

    const hidden = await person("Pia", "Gone");
    const [byId, never] = [
      await get(`/admin/people/${hidden.id}`, headers),
      await get("/admin/people/clnever00000000000000000", headers),
    ];
    expect(byId.statusCode).toBe(404);
    expect(byId.json()).toEqual(never.json());
  });

  it("sorts by name and by the last relation, pages, and leaves out a deleted account", async () => {
    const [ada, bea, cleo] = [
      await person("Ada", "Zeta"),
      await person("Bea", "Alfa"),
      await person("Cleo", "Mora"),
    ];
    await order(shop, ada.id, day(3), "a@order.test");
    await order(shop, bea.id, day(1), "b@order.test");
    await order(shop, cleo.id, day(2), "c@order.test");
    const gone = await person("Dan", "Gone");
    await order(shop, gone.id, day(4), "d@order.test");
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    const { headers } = await asOperatorIn(app, shop, ["users:manage"]);
    const listed = async (query: string) => (await get(`/admin/people${query}`, headers)).json();
    const names = async (query: string) =>
      customers(await listed(query)).map((row) => row.firstName);
    expect(await names("")).toEqual(["Ada", "Cleo", "Bea"]);
    expect(await names("?sort=lastRelationAt")).toEqual(["Bea", "Cleo", "Ada"]);
    expect(await names("?sort=name")).toEqual(["Bea", "Cleo", "Ada"]);
    expect(await names("?sort=-name")).toEqual(["Ada", "Cleo", "Bea"]);
    // The operator has no name, so sorts last by it.
    const second = await listed("?sort=name&page=2&pageSize=2");
    expect(second).toMatchObject({ total: 4, page: 2, people: [{ firstName: "Ada" }, {}] });
    expect((await get("/admin/people?sort=createdAt", headers)).statusCode).toBe(400);
  });

  it("needs a sign-in and the permission", async () => {
    const without = (await asAdminWithCapability(app, ["media:manage"])).cookie!;
    const customer = (await asUser(app)).cookie!;
    for (const url of ["/admin/people", "/admin/people/x"]) {
      expect((await get(url, {})).statusCode).toBe(401);
      expect((await get(url, { cookie: customer })).statusCode).toBe(403);
      expect((await get(url, { cookie: without })).statusCode).toBe(403);
    }
  });
});

describe("/admin/users is the instance's", () => {
  it("🔴 refuses an operator of one organisation every route under it, by the running app", async () => {
    const sara = await person("Sara", "Bruni");
    await order(shop, sara.id, day(1), "s@order.test");
    // Every permission there is, through a role of this organisation.
    const { id, headers } = await asOperatorIn(app, shop, ["users:manage"]);
    await prisma.membership.updateMany({
      where: { userId: id, organizationId: shop.id },
      data: { roleId: await ensureSystemRole("super_admin") },
    });
    const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");
    await invalidateUser(id);

    const paths = (app.swagger() as { paths: Record<string, Record<string, unknown>> }).paths;
    const operations = Object.entries(paths)
      .filter(([path]) => /^\/admin\/users(\/|$)/.test(path))
      .flatMap(([path, methods]) => Object.keys(methods).map((method) => [method, path] as const));
    expect(operations.length).toBeGreaterThan(20);
    const answered: string[] = [];
    for (const [method, path] of operations) {
      const url = path.replace("{id}", sara.id).replace(/\{\w+\}/g, "x");
      const res = await app.inject({ method: method.toUpperCase() as "GET", url, headers });
      if (res.statusCode !== 403) answered.push(`${method} ${path}: ${res.statusCode}`);
      expect(res.body).not.toContain(sara.email);
    }
    expect(answered).toEqual([]);
    const list = await get("/admin/users", headers);
    expect(list.json().error.key).toBe("user.instance_only");
  });

  it("the menu shows each operator the pages they may open", async () => {
    const pages = async (headers: Record<string, string>) => [
      ...new Set((await get("/admin/navigation", headers)).body.match(/"people\.(people|users)"/g)),
    ];
    const tenant = await asOperatorIn(app, shop, ["users:manage"]);
    expect(await pages(tenant.headers)).toEqual(['"people.people"']);
    expect(await pages({ cookie: (await asAdmin(app)).cookie! })).toEqual([
      '"people.users"',
      '"people.people"',
    ]);
  });

  it("a search leads to the page its reader may open", async () => {
    const sara = await person("Sarabella", "Bruni");
    await order(shop, sara.id, day(1), "s@order.test");
    await person("Sarabella", "Stranger");
    const hits = async (headers: Record<string, string>) =>
      (await get("/admin/search?q=Sarabella&types=users", headers))
        .json()
        .groups.flatMap((group: { hits: { adminPath: string }[] }) => group.hits)
        .map((hit: { adminPath: string }) => hit.adminPath);
    const tenant = await asOperatorIn(app, shop, ["users:manage"]);
    expect(await hits(tenant.headers)).toEqual([`/people/people/${sara.id}`]);
    const all = await hits({ cookie: (await asAdmin(app)).cookie! });
    expect(all).toHaveLength(2);
    expect(all).toContain(`/people/users/${sara.id}`);
  });
});
