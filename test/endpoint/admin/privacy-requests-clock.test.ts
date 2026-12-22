import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * F-289 — the desk shows an export's status by the clock.
 *   GET /admin/privacy/requests → docs/endpoints/scenarios/admin-privacy/GET_admin_privacy_requests.md
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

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

const BASE = "/admin/privacy/requests";
let seq = 0;
async function exportRequest(expiresAt: Date) {
  seq += 1;
  const user = await prisma.user.create({ data: { email: `p${seq}-${Date.now()}@example.test` } });
  return prisma.dataExportRequest.create({
    data: { userId: user.id, status: "READY", expiresAt },
  });
}
const get = async (query = "") => {
  const admin = await asAdmin(app);
  return app.inject({ method: "GET", url: `${BASE}${query}`, headers: { cookie: admin.cookie } });
};
const statusOf = (
  res: { json: () => { requests: { id: string; status: string }[] } },
  id: string,
) => res.json().requests.find((r) => r.id === id)?.status;

describe("GET /admin/privacy/requests — F-289: the status of an export by the clock", () => {
  it("🔴 F-289: a READY copy whose window has closed is EXPIRED, as the person's own read says", async () => {
    const lapsed = await exportRequest(new Date(Date.now() - 60_000));
    const open = await exportRequest(new Date(Date.now() + 3_600_000));
    const res = await get();
    expect(res.statusCode, res.body).toBe(200);
    expect(statusOf(res, lapsed.id)).toBe("EXPIRED");
    expect(statusOf(res, open.id)).toBe("READY");
    expect(
      (await prisma.dataExportRequest.findUniqueOrThrow({ where: { id: lapsed.id } })).status,
    ).toBe("READY");
  });

  it("🔴 F-289: the status filter reads it the same way", async () => {
    const lapsed = await exportRequest(new Date(Date.now() - 60_000));
    const open = await exportRequest(new Date(Date.now() + 3_600_000));
    const expired = await get("?status=EXPIRED");
    expect(expired.json().requests.map((r: { id: string }) => r.id)).toEqual([lapsed.id]);
    const ready = await get("?status=READY");
    expect(ready.json().requests.map((r: { id: string }) => r.id)).toEqual([open.id]);
    expect(ready.json().total).toBe(1);
  });
});
