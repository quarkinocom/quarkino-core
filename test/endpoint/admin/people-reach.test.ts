import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  asAdmin,
  asOperatorIn,
  ensureSystemRole,
  type GrantableCapability,
} from "../../helpers/actors.js";

vi.mock("../../../src/services/notifications/notify.js", () => ({
  notify: vi.fn().mockResolvedValue(undefined),
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { invalidateUser } = await import("../../../src/services/authz/capability-resolver.js");

/**
 * Every other way to a person (#222): notes, history, bulk actions, saved
 * views, files, the dashboard, a granted membership, a label, the permission
 * explainer. One rule over all of them: an operator of one organisation reaches
 * its own people, and never the account.
 */

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app.close());

type Headers = Record<string, string>;
let shop: { id: string; key: string };
let other: { id: string; key: string };
let known: string;
let stranger: string;
/** Holds every permission there is, in the shop only. */
let tenant: Headers;
let tenantId: string;
let instance: Headers;
let n = 0;
const next = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(n += 1)}`;

const superIn = async (org: { id: string; key: string }) => {
  const actor = await asOperatorIn(app, org, ["users:manage"] satisfies GrantableCapability[]);
  await prisma.membership.updateMany({
    where: { userId: actor.id, organizationId: org.id },
    data: { roleId: await ensureSystemRole("super_admin") },
  });
  await invalidateUser(actor.id);
  return actor;
};
const customerOf = async (org: { id: string }, firstName: string) => {
  const { id } = await prisma.user.create({
    data: { email: `${next("secret")}@account.test`, firstName },
  });
  await order(org, id);
  return id;
};
const order = (org: { id: string }, userId: string) =>
  prisma.order.create({
    data: {
      organizationId: org.id,
      orderNumber: next("O"),
      userId,
      email: "typed@order.test",
      customerActedAt: new Date(),
      subtotalCents: 0,
      totalCents: 0,
      netCents: 0,
      vatCents: 0,
    },
  });

beforeEach(async () => {
  await resetDatabase();
  shop = await prisma.organization.create({ data: { key: next("shop"), name: "Shop" } });
  other = await prisma.organization.create({ data: { key: next("other"), name: "Other" } });
  known = await customerOf(shop, "Known");
  stranger = await customerOf(other, "Stranger");
  const operator = await superIn(shop);
  tenant = operator.headers;
  tenantId = operator.id;
  instance = { cookie: (await asAdmin(app)).cookie! };
});

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE") => {
  return (url: string, headers: Headers, payload?: object) =>
    app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
};
const [get, post, put, patch, del] = (["GET", "POST", "PUT", "PATCH", "DELETE"] as const).map(call);

describe("notes on a person", () => {
  it("🔴 an organisation reads and writes its own, on its own people; the instance reads all", async () => {
    await order(other, known);
    const second = await superIn(other);
    const url = `/admin/remarks/user/${known}`;
    const bodies = async (headers: Headers) =>
      (await get!(url, headers))
        .json()
        .remarks.map((r: { body: string }) => r.body)
        .sort();

    const mine = await post!(url, tenant, { body: "from the shop" });
    expect(mine.statusCode, mine.body).toBe(201);
    expect((await post!(url, second.headers, { body: "from the other" })).statusCode).toBe(201);
    const ours = await post!(url, instance, { body: "from the instance" });
    expect(await bodies(tenant)).toEqual(["from the shop"]);
    expect(await bodies(second.headers)).toEqual(["from the other"]);
    expect(await bodies(instance)).toEqual([
      "from the instance",
      "from the other",
      "from the shop",
    ]);

    // By the note's id, somebody else's does not exist: read, pin, answer, delete.
    for (const id of [mine.json().id, ours.json().id]) {
      expect((await get!(`/admin/remarks/threads/${id}`, second.headers)).statusCode).toBe(404);
      const pin = await patch!(`/admin/remarks/${id}`, second.headers, { isPinned: true });
      expect(pin.statusCode).toBe(404);
      expect((await del!(`/admin/remarks/${id}`, second.headers)).statusCode).toBe(404);
      const answer = await post!(url, second.headers, { body: "x", parentId: id });
      expect(answer.statusCode).toBe(404);
    }
    expect(await prisma.remark.count({ where: { isPinned: true } })).toBe(0);

    // A person who has done nothing there is nobody.
    const far = `/admin/remarks/user/${stranger}`;
    expect((await get!(far, tenant)).statusCode).toBe(404);
    expect((await post!(far, tenant, { body: "x" })).statusCode).toBe(404);
  });
});

describe("the account behind a person", () => {
  it("🔴 its history, its bulk actions and its saved views are the instance's", async () => {
    for (const type of ["user", "address"]) {
      expect((await get!(`/admin/history/${type}/${known}`, tenant)).statusCode, type).toBe(404);
    }
    expect((await get!(`/admin/history/user/${known}`, instance)).statusCode).toBe(200);

    for (const dryRun of [true, false]) {
      const payload = { action: "deactivate", ids: [known], dryRun };
      const res = await post!("/admin/bulk/users", tenant, payload);
      expect(res.statusCode).toBe(403);
      expect(res.json().error.key).toBe("user.instance_only");
    }
    expect((await get!("/admin/bulk/users/actions", tenant)).statusCode).toBe(403);
    expect((await get!("/admin/bulk/users/actions", instance)).statusCode).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: known } })).status).toBe("ACTIVE");

    expect((await get!("/admin/saved-views?resource=users", tenant)).statusCode).toBe(403);
    const view = { resource: "users", name: "V", query: { filters: { q: "secret" } } };
    expect((await post!("/admin/saved-views", tenant, view)).statusCode).toBe(403);
    expect((await get!("/admin/saved-views?resource=users", instance)).statusCode).toBe(200);
  });

  it("🔴 its files: the export and the import of customers are not offered, and do not exist", async () => {
    const keys = async (url: string, field: string, headers: Headers) =>
      (await get!(url, headers)).json()[field].map((one: { key: string }) => one.key);
    expect(await keys("/admin/exports", "exporters", tenant)).not.toContain("people.customers");
    expect(await keys("/admin/exports", "exporters", instance)).toContain("people.customers");
    expect(await keys("/admin/exports", "exporters", tenant)).not.toEqual([]);
    expect(await keys("/admin/imports", "importers", tenant)).not.toContain("people.customers");
    expect(await keys("/admin/imports", "importers", instance)).toContain("people.customers");

    const template = "/admin/imports/people.customers/template";
    expect((await get!(template, tenant)).statusCode).toBe(404);
    expect((await get!(template, instance)).statusCode).toBe(200);
    const run = (key: string) => post!(`/admin/exports/${key}`, tenant, { format: "csv" });
    const [hidden, unknown] = [await run("people.customers"), await run("people.nothing")];
    expect(hidden.statusCode, hidden.body).toBe(404);
    expect(hidden.json()).toEqual(unknown.json());
  });

  it("the dashboard counts accounts for the instance only", async () => {
    // A tile somebody may not open answers as one that does not exist.
    for (const key of ["signups", "count", "totals", "recent_signups"]) {
      const url = `/admin/dashboard/widgets/users.${key}`;
      expect((await get!(url, tenant)).statusCode, key).toBe(404);
      expect((await get!(url, instance)).statusCode, key).toBe(200);
    }
  });

  it("a label, a group and a tax profile are on the account", async () => {
    await prisma.label.create({ data: { key: "vip", name: "VIP" } });
    const label = `/admin/labels/vip/on/users/${known}`;
    expect((await put!(label, tenant)).statusCode).toBe(404);
    expect((await put!(label, instance)).statusCode).toBeLessThan(300);
    for (const path of [
      `/admin/commerce/customers/${known}/groups`,
      `/admin/tax/customers/${known}/tax-profile`,
    ]) {
      const res = await get!(path, tenant);
      expect(res.statusCode, path).toBe(403);
      expect(res.json().error.key).toBe("user.instance_only");
    }
  });
});

describe("a person by id", () => {
  it("🔴 memberships and the permission explainer answer for the organisation's own, and nobody else", async () => {
    const memberships = (id: string) => get!(`/admin/commerce/customers/${id}/memberships`, tenant);
    expect((await memberships(known)).statusCode).toBe(200);
    expect((await memberships(stranger)).statusCode).toBe(404);

    const explain = (id: string) =>
      get!(`/admin/permissions/explain?permission=orders.list&userId=${id}`, tenant);
    expect((await explain(tenantId)).statusCode).toBe(200);
    expect((await explain(known)).statusCode).toBe(200);
    const [far, nobody] = [await explain(stranger), await explain("clnever00000000000000000")];
    expect(far.statusCode).toBe(404);
    expect(far.json()).toEqual(nobody.json());
  });
});
