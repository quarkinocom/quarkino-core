import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { expectError } from "../../../helpers/contract.js";
import { makeQueueMocks } from "../../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../../src/app.js");
const { prisma, resetDatabase } = await import("../../../helpers/db.js");
const { BANS, DESK_MODULES, operator } = await import("../../../helpers/helpdesk-desk.js");
const { organization } = await import("../../../helpers/helpdesk-widget.js");

/**
 * The organisation's visitor bans (#183 D9): its own only, newest first,
 * expired ones marked and kept until retention takes them, and never an
 * address or a digest in the answer.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp({ modules: [...DESK_MODULES] });
  await app.ready();
});
afterAll(async () => app?.close());
beforeEach(async () => {
  await resetDatabase();
});

const DIGEST = "a".repeat(64);

async function banOf(organizationId: string, over: { expiresAt?: Date; createdAt?: Date } = {}) {
  const visitor = await prisma.helpdeskVisitor.create({
    data: { organizationId, tokenHash: `t-${Math.random()}`, bucketHash: DIGEST, name: "Visitor" },
  });
  return prisma.helpdeskBan.create({
    data: { organizationId, visitorId: visitor.id, covers: "bucket", bucketHash: DIGEST, ...over },
  });
}

const list = (headers: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `${BANS}${query}`, headers });

describe("GET /admin/helpdesk/bans — the organisation's visitor bans", () => {
  it("🔒 S1 200 · round-trip — its own only, newest first, expired marked, no digest", async () => {
    const org = await organization();
    const mod = await operator(app, org, ["helpdesk:moderate"]);
    const old = await banOf(org.id, {
      createdAt: new Date(Date.now() - 60_000),
      expiresAt: new Date(Date.now() - 1000),
    });
    const fresh = await banOf(org.id);
    await banOf((await organization()).id);

    const res = await list(mod.headers);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ total: 2, page: 1 });
    expect(body.bans.map((b: { id: string }) => b.id)).toEqual([fresh.id, old.id]);
    expect(body.bans[0]).toMatchObject({
      active: true,
      covers: "bucket",
      visitor: { name: "Visitor" },
    });
    expect(body.bans[1]).toMatchObject({ active: false });
    expect(res.body).not.toContain(DIGEST);
  });

  it("S2 200 · filter — `state` and `visitorId` narrow it", async () => {
    const org = await organization();
    const mod = await operator(app, org, ["helpdesk:moderate"]);
    const expired = await banOf(org.id, { expiresAt: new Date(Date.now() - 1000) });
    const standing = await banOf(org.id, { expiresAt: new Date(Date.now() + 60_000) });
    const ids = async (q: string) =>
      (await list(mod.headers, q)).json().bans.map((b: { id: string }) => b.id);
    expect(await ids("?state=active")).toEqual([standing.id]);
    expect(await ids("?state=expired")).toEqual([expired.id]);
    expect(await ids(`?visitorId=${expired.visitorId}`)).toEqual([expired.id]);
  });

  it("🔒 S3 200 · scope — another organisation's operator sees none of these", async () => {
    const org = await organization();
    await banOf(org.id);
    const other = await organization();
    const theirs = await operator(app, other, ["helpdesk:moderate"]);
    expect((await list(theirs.headers)).json()).toMatchObject({ bans: [], total: 0 });
  });

  it("S7 200 · round-trip — a site-named visitor is told from an anonymous one (`identified`)", async () => {
    const org = await organization();
    const mod = await operator(app, org, ["helpdesk:moderate"]);
    const anonymous = await banOf(org.id);
    const site = await prisma.helpdeskVisitor.create({
      data: {
        organizationId: org.id,
        tokenHash: `t-${Math.random()}`,
        externalId: "site-user-42",
        name: "Named by the site",
      },
    });
    await prisma.helpdeskBan.create({ data: { organizationId: org.id, visitorId: site.id } });
    const bans = (await list(mod.headers)).json().bans as {
      visitor: { id: string; identified: boolean; externalId: string | null };
    }[];
    const view = (id: string) => bans.find((b) => b.visitor.id === id)?.visitor;
    expect(
      view(site.id),
      "a visitor the site vouched for (a signed token's `sub`) must read as identified, so the screen does not show the site's name as typed",
    ).toMatchObject({ identified: true, externalId: "site-user-42", name: "Named by the site" });
    expect(
      view(anonymous.visitorId),
      "an anonymous browser must not read as identified: whatever it says, it typed",
    ).toMatchObject({ identified: false, externalId: null });
  });

  it("S4 400 · validation — an unknown state", async () => {
    const org = await organization();
    const mod = await operator(app, org, ["helpdesk:moderate"]);
    expectError(await list(mod.headers, "?state=lifted"), 400);
  });

  it("S5 401 · unauth — no session", async () => {
    expectError(await list({}), 401, "UNAUTHORIZED");
  });

  it("S6 403 · forbidden — an agent who works the desk", async () => {
    const org = await organization();
    const agent = await operator(app, org, ["helpdesk:work"]);
    expectError(await list(agent.headers), 403, "FORBIDDEN");
  });
});
