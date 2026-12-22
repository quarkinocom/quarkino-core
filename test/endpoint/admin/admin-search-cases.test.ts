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
beforeEach(async () => resetDatabase());

describe("GET /admin/search — F-597: a case of a phone-only account", () => {
  it("🔴 F-597: the subtitle omits a missing email instead of printing null", async () => {
    const admin = await asAdmin(app, ["cases:manage"] as never);
    const owner = await prisma.user.create({ data: { phone: "+989121110000", email: null } });
    const type = await prisma.contentType.create({
      data: { key: "program", name: "Program", kind: "COLLECTION" },
    });
    await prisma.case.create({
      data: {
        userId: owner.id,
        contentTypeId: type.id,
        trackingCode: "QK-PHONE-1",
        status: "draft",
      },
    });

    const res = await app.inject({
      method: "GET",
      url: "/admin/search?q=PHONE-1",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    const groups = res.json().groups as { provider: string; hits: { subtitle?: string }[] }[];
    const hit = groups.find((g) => g.provider === "cases")?.hits[0];
    expect(hit, "the case was not found").toBeDefined();
    expect(hit!.subtitle).toBe("draft");
  });
});
