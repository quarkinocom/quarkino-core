import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asOperatorIn, asAdminWithCapability } = await import("../../helpers/actors.js");
const { anAssetIn } = await import("../../helpers/assets.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

const unique = () => Math.random().toString(36).slice(2, 10);

async function aCaseWithDocument(organizationId: string, email: string, status = "pending") {
  const owner = await prisma.user.create({ data: { email, role: "CUSTOMER" } });
  const type = await prisma.contentType.create({
    data: { key: `prog-${unique()}`, name: "Programme", kind: "COLLECTION", config: {} },
  });
  const kase = await prisma.case.create({
    data: {
      userId: owner.id,
      contentTypeId: type.id,
      organizationId,
      status: "draft",
      trackingCode: `CASE-${unique()}`,
      data: {},
    },
  });
  const document = await prisma.caseDocument.create({
    data: {
      userId: owner.id,
      caseId: kase.id,
      type: "identity",
      assetId: await anAssetIn(organizationId, "RAW"),
      status,
    },
  });
  return { kase, document };
}

describe("GET /admin/cases/documents — F-246: the documents waiting for review", () => {
  it("🔴 F-246: lists the pending documents of the acting organisation with the case's number, and no address of the account", async () => {
    const a = await prisma.organization.create({ data: { key: `org-a-${unique()}`, name: "A" } });
    const b = await prisma.organization.create({ data: { key: `org-b-${unique()}`, name: "B" } });
    const operator = await asOperatorIn(app, a, ["cases:manage"]);
    const mine = await aCaseWithDocument(a.id, `mine-${unique()}@x.test`);
    await aCaseWithDocument(a.id, `done-${unique()}@x.test`, "approved");
    await aCaseWithDocument(b.id, `theirs-${unique()}@x.test`);

    const res = await app.inject({
      method: "GET",
      url: "/admin/cases/documents",
      headers: operator.headers,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // The badge and the list agree: one pending document in this organisation.
    expect(body.total).toBe(1);
    expect(body.items).toEqual([
      expect.objectContaining({
        id: mine.document.id,
        caseId: mine.kase.id,
        trackingCode: mine.kase.trackingCode,
        // The account's own address is the instance's; this organisation's records hold none (#222).
        ownerEmail: null,
        type: "identity",
        status: "pending",
        createdAt: expect.any(String),
      }),
    ]);
    expect(JSON.stringify(body)).not.toContain("storageKey");
  });

  it("pages the list, oldest first", async () => {
    const operator = await asAdminWithCapability(app, ["cases:manage"]);
    for (let i = 0; i < 3; i += 1) {
      await aCaseWithDocument(ROOT_ORGANIZATION_ID, `p${i}-${unique()}@x.test`);
    }
    const res = await app.inject({
      method: "GET",
      url: "/admin/cases/documents?pageSize=2&page=2",
      headers: { cookie: operator.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(res.json().items).toHaveLength(1);
  });

  it("🔒 is refused to somebody who may not review, and to no session", async () => {
    const other = await asAdminWithCapability(app, ["content:manage"]);
    const refused = await app.inject({
      method: "GET",
      url: "/admin/cases/documents",
      headers: { cookie: other.cookie },
    });
    expect(refused.statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/admin/cases/documents" })).statusCode).toBe(
      401,
    );
  });

  it("🔴 #129: filters by review status, newest first, and `any` lists every document", async () => {
    const operator = await asAdminWithCapability(app, ["cases:manage"]);
    const first = await aCaseWithDocument(ROOT_ORGANIZATION_ID, `a-${unique()}@x.test`, "approved");
    await new Promise((r) => setTimeout(r, 5));
    const second = await aCaseWithDocument(
      ROOT_ORGANIZATION_ID,
      `b-${unique()}@x.test`,
      "approved",
    );
    await aCaseWithDocument(ROOT_ORGANIZATION_ID, `c-${unique()}@x.test`, "rejected");
    await aCaseWithDocument(ROOT_ORGANIZATION_ID, `d-${unique()}@x.test`, "pending");
    const ask = async (query: string) =>
      (
        await app.inject({
          method: "GET",
          url: `/admin/cases/documents${query}`,
          headers: { cookie: operator.cookie },
        })
      ).json();

    const approved = await ask("?status=approved");
    expect(approved.total).toBe(2);
    expect(approved.items.map((i: { id: string }) => i.id)).toEqual([
      second.document.id,
      first.document.id,
    ]);
    expect((await ask("?status=rejected")).total).toBe(1);
    expect((await ask("?status=any")).total).toBe(4);
    // Unchanged: no status is the queue of what waits.
    expect((await ask("")).total).toBe(1);
    const refused = await app.inject({
      method: "GET",
      url: "/admin/cases/documents?status=bogus",
      headers: { cookie: operator.cookie },
    });
    expect(refused.statusCode).toBe(400);
  });
});
