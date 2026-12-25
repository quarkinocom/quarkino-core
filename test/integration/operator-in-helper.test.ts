import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asOperatorIn } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { buildApp } from "../../src/app.js";
import { ROOT_ORGANIZATION_KEY } from "../../src/services/organization/constants.js";

/**
 * `asOperatorIn` stands for the operator an organisation invited, and every
 * refusal tried with it is only as good as that. Such an operator holds their
 * role through the membership and nowhere else, while every account is enrolled
 * in the root by a trigger: an actor who also held the role globally held it at
 * the root, so a refusal tried there passed or failed on a grant nobody gave.
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const organization = (key: string) => prisma.organization.create({ data: { key, name: key } });

/** What the audit log answers this cookie, acting where `organizationKey` says. */
async function reads(cookie: string, organizationKey?: string) {
  const res = await app.inject({
    url: "/admin/audit-logs",
    headers: { cookie, ...(organizationKey ? { "x-organization": organizationKey } : {}) },
  });
  return res.statusCode;
}

describe("asOperatorIn, the tests' operator of one organisation", () => {
  it("🔒 holds the role in that organisation, and nothing at the root or in another", async () => {
    const [b, c] = [await organization("b"), await organization("c")];
    const { cookie, id } = await asOperatorIn(app, b, ["audit:read"]);
    expect.soft(await reads(cookie, b.key), "in b").toBe(200);
    expect.soft(await reads(cookie, ROOT_ORGANIZATION_KEY), "at the root, by name").toBe(403);
    expect.soft(await reads(cookie), "at the root, by default").toBe(403);
    expect.soft(await reads(cookie, c.key), "in c").toBe(403);
    expect(await prisma.roleAssignment.count({ where: { userId: id } })).toBe(0);
  });

  it("holds it at the root as well, only where a test asks for `allOrgs`", async () => {
    const [b, c] = [await organization("b"), await organization("c")];
    const { cookie } = await asOperatorIn(app, b, ["audit:read"], { allOrgs: true });
    expect.soft(await reads(cookie, b.key), "in b").toBe(200);
    expect.soft(await reads(cookie, ROOT_ORGANIZATION_KEY), "at the root").toBe(200);
    expect.soft(await reads(cookie, c.key), "in c, no member of it").toBe(403);
  });
});
