import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asAdmin, asOperatorIn } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";
import { buildApp } from "../../src/app.js";
import { invalidateUser } from "../../src/services/authz/capability-resolver.js";
import { permissionGranted } from "../../src/services/authz/catalog.js";
import { resolvePermissions } from "../../src/services/authz/permission-resolver.js";
import {
  ROOT_ORGANIZATION_ID,
  ROOT_ORGANIZATION_KEY,
} from "../../src/services/organization/constants.js";
import {
  noticeTo,
  permissionsInOrganization,
  permissionsOverOrganization,
} from "../../src/services/organization/organization-grants.js";

/**
 * What a person may do in an organisation, asked after their request is over.
 *
 * A worker has no request to read it from, so it asks a function; that function
 * and the request pipeline have to give one answer, or a job does what its
 * requester could not. Held here by asking both, for every kind of standing.
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const organization = (key: string) => prisma.organization.create({ data: { key, name: key } });
const sorted = (values: Iterable<string>) => [...values].sort();

/** What the pipeline gives this account acting there; null when it refuses them. */
async function requestSays(cookie: string, key: string): Promise<string[] | null> {
  const res = await app.inject({
    url: "/admin/me",
    headers: { cookie, "x-organization": key },
  });
  if (res.statusCode === 403) return null;
  expect(res.statusCode, res.payload).toBe(200);
  return sorted(res.json().permissions);
}

describe("permissionsInOrganization answers as a request does", () => {
  it("for somebody of the root alone, as on an instance with one organisation: what they always held", async () => {
    const operator = await asAdmin(app, ["orders:manage", "content:manage"]);
    const held = sorted(await permissionsInOrganization(operator.id, ROOT_ORGANIZATION_ID));
    expect(held.length).toBeGreaterThan(0);
    expect(held).toEqual(await requestSays(operator.cookie, ROOT_ORGANIZATION_KEY));
    expect(held).toEqual(sorted(await resolvePermissions(operator.id)));
    expect(sorted(await permissionsOverOrganization(operator.id, ROOT_ORGANIZATION_ID))).toEqual(
      held,
    );
  });

  it("for somebody an organisation invited: their role there, and nothing at the root or elsewhere", async () => {
    const [shop, other] = [await organization("shop"), await organization("other")];
    const operator = await asOperatorIn(app, shop, ["orders:manage"]);
    const held = await permissionsInOrganization(operator.id, shop.id);
    expect(permissionGranted(held, "orders.view")).toBe(true);
    expect(sorted(held)).toEqual(await requestSays(operator.cookie, shop.key));
    expect(await permissionsInOrganization(operator.id, ROOT_ORGANIZATION_ID)).toEqual([]);
    expect(await permissionsInOrganization(operator.id, other.id)).toEqual([]);
    expect(await requestSays(operator.cookie, other.key)).toBeNull();
  });

  it("for somebody who holds more at the root: the membership's rights replace those", async () => {
    const shop = await organization("shop");
    const operator = await asOperatorIn(app, shop, ["orders:manage"]);
    const wide = await asAdmin(app, ["content:manage", "orders:manage@all_orgs"]);
    const role = await prisma.roleAssignment.findFirstOrThrow({ where: { userId: wide.id } });
    await prisma.roleAssignment.create({ data: { userId: operator.id, roleId: role.roleId } });
    await invalidateUser(operator.id);

    const held = await permissionsInOrganization(operator.id, shop.id);
    expect(sorted(held)).toEqual(await requestSays(operator.cookie, shop.key));
    expect(permissionGranted(held, "content.edit")).toBe(false);
    expect(held.filter((grant) => grant.endsWith(":all_orgs"))).toEqual([]);
  });

  const lost: [string, (userId: string, organizationId: string) => Promise<unknown>][] = [
    [
      "suspended",
      (userId, organizationId) =>
        prisma.membership.updateMany({
          where: { userId, organizationId },
          data: { status: "SUSPENDED" },
        }),
    ],
    [
      "lapsed",
      (userId, organizationId) =>
        prisma.membership.updateMany({
          where: { userId, organizationId },
          data: { expiresAt: new Date(Date.now() - 60_000) },
        }),
    ],
    [
      "removed",
      (userId, organizationId) =>
        prisma.membership.deleteMany({ where: { userId, organizationId } }),
    ],
    [
      "of an organisation that is itself suspended",
      (_userId, organizationId) =>
        prisma.organization.update({
          where: { id: organizationId },
          data: { status: "SUSPENDED" },
        }),
    ],
  ];
  it.each(lost)("a membership %s counts as none", async (_name, lose) => {
    const shop = await organization("shop");
    const operator = await asOperatorIn(app, shop, ["orders:manage"], { allOrgs: true });
    expect(await permissionsInOrganization(operator.id, shop.id)).not.toEqual([]);
    await lose(operator.id, shop.id);
    expect(await permissionsInOrganization(operator.id, shop.id)).toEqual([]);
    expect(await requestSays(operator.cookie, shop.key)).toBeNull();
  });
});

describe("permissionsOverOrganization, for work that kept no acting organisation", () => {
  it("adds what is held at the root for every organisation, and never a plain right there", async () => {
    const shop = await organization("shop");
    const plain = await asAdmin(app, ["orders:manage"]);
    expect(await permissionsOverOrganization(plain.id, shop.id)).toEqual([]);
    const everywhere = await asAdmin(app, ["orders:manage@all_orgs", "content:manage"]);
    const held = await permissionsOverOrganization(everywhere.id, shop.id);
    expect(permissionGranted(held, "orders.view")).toBe(true);
    expect(permissionGranted(held, "content.edit")).toBe(false);
  });
});

describe("noticeTo", () => {
  it("names the organisation's own people who hold the right, and nobody else", async () => {
    const [shop, other] = [await organization("shop"), await organization("other")];
    const holder = await asOperatorIn(app, shop, ["orders:manage"]);
    await asOperatorIn(app, shop, ["content:manage"]);
    await asOperatorIn(app, other, ["orders:manage"]);
    const gone = await asOperatorIn(app, shop, ["orders:manage"]);
    await prisma.membership.updateMany({
      where: { userId: gone.id, organizationId: shop.id },
      data: { status: "SUSPENDED" },
    });
    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: holder.id } });
    expect(await noticeTo(shop.id, "orders.export")).toEqual({
      organization: { id: shop.id, isRoot: false },
      admin: [email],
    });
  });

  it("leaves the root to its ops inbox, as before", async () => {
    await asAdmin(app, ["orders:manage"]);
    expect(await noticeTo(ROOT_ORGANIZATION_ID, "orders.export")).toEqual({
      organization: { id: ROOT_ORGANIZATION_ID, isRoot: true },
    });
  });
});
