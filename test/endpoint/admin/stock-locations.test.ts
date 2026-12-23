import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { ROOT_ORGANIZATION_ID } from "../../../src/services/organization/constants.js";

/**
 * #172 — `GET /admin/inventory/locations`: where a transfer may move stock.
 *
 * The transfer took two location ids and nothing listed them. The list is the
 * operator's organisations' locations, the default first, and needs the same
 * capability as the other inventory reads.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability, asAdminWithout, asOperatorIn } =
  await import("../../helpers/actors.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

const list = (headers: Record<string, string>) =>
  app.inject({ method: "GET", url: "/admin/inventory/locations", headers });

async function locationsIn(organizationId: string, keys: string[]) {
  for (const [i, key] of keys.entries()) {
    await prisma.stockLocation.upsert({
      where: { organizationId_key: { organizationId, key } },
      create: { organizationId, key, name: key, isDefault: i === 0 },
      update: {},
    });
  }
}

describe("GET /admin/inventory/locations — #172", () => {
  it("🔴 S1 200 — the locations a transfer takes, the default first", async () => {
    await locationsIn(ROOT_ORGANIZATION_ID, ["default", "backroom"]);
    const admin = await asAdminWithCapability(app, ["settings:manage"]);
    const res = await list({ cookie: admin.cookie! });
    expect(res.statusCode, res.body).toBe(200);
    const { locations } = res.json() as {
      locations: { key: string; isDefault: boolean; organizationId: string }[];
    };
    const root = locations.filter((l) => l.organizationId === ROOT_ORGANIZATION_ID);
    expect(root[0]).toMatchObject({ isDefault: true });
    expect(root.map((l) => l.key).sort()).toEqual(
      (await prisma.stockLocation.findMany({ where: { organizationId: ROOT_ORGANIZATION_ID } }))
        .map((l) => l.key)
        .sort(),
    );
  });

  it("🔴 S2 200 — a company's operator is shown that company's locations only", async () => {
    await locationsIn(ROOT_ORGANIZATION_ID, ["default", "backroom"]);
    const acme = await prisma.organization.create({ data: { key: "acme", name: "Acme" } });
    await locationsIn(acme.id, ["default", "van"]);
    const operator = await asOperatorIn(app, acme, ["settings:manage"]);

    const res = await list(operator.headers);
    expect(res.statusCode, res.body).toBe(200);
    const { locations } = res.json() as { locations: { organizationId: string; key: string }[] };
    expect(new Set(locations.map((l) => l.organizationId))).toEqual(new Set([acme.id]));
    expect(locations.map((l) => l.key)).toEqual(["default", "van"]);
  });

  it("S3 403 then 401 — the capability, then the session", async () => {
    const without = await asAdminWithout(app, "settings:manage");
    expect((await list({ cookie: without.cookie! })).statusCode).toBe(403);
    expect((await list({})).statusCode).toBe(401);
  });
});
