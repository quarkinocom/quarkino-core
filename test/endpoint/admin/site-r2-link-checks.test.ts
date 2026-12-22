import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks: make } = await import("../../helpers/queue-mocks.js");
  return make();
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdminWithCapability } = await import("../../helpers/actors.js");
const service = await import("../../../src/services/seo/link-check.service.js");

describe("GET /admin/links/checks/{id} — F-404: the organisation reach follows the links grant", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  async function otherOrgRun() {
    const org = await prisma.organization.create({ data: { key: "other-l", name: "Other" } });
    return prisma.linkCheckRun.create({ data: { organizationId: org.id, status: "COMPLETED" } });
  }

  it("🔴 F-404: a content all_orgs grant reads another organisation's run, list and results", async () => {
    const run = await otherOrgRun();
    const admin = await asAdminWithCapability(app, ["content:manage@all_orgs"]);
    const one = await app.inject({
      method: "GET",
      url: `/admin/links/checks/${run.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(one.statusCode).toBe(200);
    const list = await app.inject({
      method: "GET",
      url: "/admin/links/checks",
      headers: { cookie: admin.cookie },
    });
    expect(list.json().runs.map((r: { id: string }) => r.id)).toContain(run.id);
    const results = await app.inject({
      method: "GET",
      url: `/admin/links/checks/${run.id}/results`,
      headers: { cookie: admin.cookie },
    });
    expect(results.statusCode).toBe(200);
  });

  it("a plain content grant still sees only its own organisation", async () => {
    const run = await otherOrgRun();
    const admin = await asAdminWithCapability(app, ["content:manage"]);
    const one = await app.inject({
      method: "GET",
      url: `/admin/links/checks/${run.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(one.statusCode).toBe(404);
  });
});

describe("GET /admin/links/checks/{id} — F-619: the coverage sentence is localised", () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase());

  it("🔴 F-619: the sentence differs between en and fa", async () => {
    const run = await prisma.linkCheckRun.create({
      data: { organizationId: "org_root", status: "COMPLETED" },
    });
    const admin = await asAdminWithCapability(app, ["content:manage"]);
    const get = async (locale: string) =>
      (
        await app.inject({
          method: "GET",
          url: `/admin/links/checks/${run.id}`,
          headers: { cookie: admin.cookie, "accept-language": locale },
        })
      ).json().data.coverage as string;
    const en = await get("en");
    const fa = await get("fa");
    expect(en).toMatch(/Entry bodies only/);
    expect(fa).not.toBe(en);
    expect(fa).toMatch(/[\u0600-\u06FF]/);
  });
});

describe("link check sweep — F-405: a run that stopped is closed", () => {
  beforeEach(async () => resetDatabase());

  it("🔴 F-405: a RUNNING run older than the limit becomes FAILED, a fresh one stays", async () => {
    const old = await prisma.linkCheckRun.create({
      data: {
        organizationId: "org_root",
        status: "RUNNING",
        startedAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
      },
    });
    const fresh = await prisma.linkCheckRun.create({
      data: { organizationId: "org_root", status: "RUNNING", startedAt: new Date() },
    });
    const closed = await service.sweepStaleLinkChecks();
    expect(closed).toBe(1);
    const o = await prisma.linkCheckRun.findUniqueOrThrow({ where: { id: old.id } });
    expect(o.status).toBe("FAILED");
    expect(o.finishedAt).not.toBeNull();
    expect(o.failureReason).toBeTruthy();
    const f = await prisma.linkCheckRun.findUniqueOrThrow({ where: { id: fresh.id } });
    expect(f.status).toBe("RUNNING");
  });
});
