import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

describe("GET /admin/users — #144: the ids filter", () => {
  async function three() {
    const admin = await asAdmin(app, ["users:manage"]);
    const people = await Promise.all(
      ["a", "b", "c"].map((name) =>
        prisma.user.create({ data: { email: `${name}-ids@x.test`, firstName: name } }),
      ),
    );
    return { admin, people };
  }
  const list = async (cookie: string, query: string) => {
    const res = await app.inject({
      method: "GET",
      url: `/admin/users?${query}`,
      headers: { cookie },
    });
    return res;
  };
  const emails = (body: { users: { email: string }[] }) => body.users.map((u) => u.email).sort();

  it("F-144.6: `ids` is already a filter of the user list: comma-separated, the named accounts only", async () => {
    // The point of the issue was a doubt, and this is its answer: the list
    // contract (#558) gives every list `ids`, so a coupon's customer list can
    // be shown as names with no new parameter.
    const { admin, people } = await three();
    const [a, b] = people;
    const res = await list(admin.cookie, `ids=${a!.id},${b!.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(emails(res.json())).toEqual(["a-ids@x.test", "b-ids@x.test"]);
    expect(res.json().total).toBe(2);
  });

  it("F-144.6: an id that is no account is not in the answer; no ids at all lists everyone", async () => {
    const { admin, people } = await three();
    const res = await list(admin.cookie, `ids=${people[2]!.id},does-not-exist`);
    expect(emails(res.json())).toEqual(["c-ids@x.test"]);
    const all = await list(admin.cookie, "");
    expect(all.json().total).toBeGreaterThanOrEqual(3);
  });

  it("🔴 #349: `group` is the members of one customer group, on the list and in its file", async () => {
    const { admin, people } = await three();
    const group = await prisma.customerGroup.create({ data: { key: "wholesale", name: "W" } });
    await prisma.userCustomerGroup.create({
      data: { userId: people[1]!.id, groupId: group.id },
    });
    const res = await list(admin.cookie, `group=${group.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(emails(res.json())).toEqual(["b-ids@x.test"]);
    expect(res.json().total).toBe(1);
    const file = await app.inject({
      method: "GET",
      url: `/admin/users/export?group=${group.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(file.body).toContain("b-ids@x.test");
    expect(file.body).not.toContain("a-ids@x.test");
    expect(emails((await list(admin.cookie, "group=nobody")).json())).toEqual([]);
  });

  it("F-144.6: more than 100 ids is a 400 naming the limit, not a truncated page", async () => {
    const { admin } = await three();
    const ids = Array.from({ length: 101 }, (_, i) => `id${i}`);
    const res = await list(admin.cookie, `ids=${ids.join(",")}`);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.key).toBe("list.id_set_too_large");
    const exactly = await list(admin.cookie, `ids=${ids.slice(0, 100).join(",")}`);
    expect(exactly.statusCode).toBe(200);
  });
});
