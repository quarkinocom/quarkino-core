import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoPii } =
  await import("../../helpers/contract.js");

/**
 * `GET /admin/privacy/requests` — the privacy requests an operator can see
 * (#1470 D10): a person's request for a copy of their data, and an erasure a
 * retention obligation postponed. Read only, and the instance's.
 */

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
});

type Headers = Record<string, string | undefined>;
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const BASE = "/admin/privacy/requests";
const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const operator = async (): Promise<Headers> => ({ cookie: (await asAdmin(app)).cookie });
const day = 86_400_000;
let seq = 0;

async function exportRequest(over: Record<string, unknown> = {}) {
  seq += 1;
  const user = await prisma.user.create({
    data: { email: `person${seq}-${Date.now()}@example.test` },
  });
  const row = await prisma.dataExportRequest.create({
    data: { userId: user.id, status: "READY", ...over } as never,
  });
  return { user, row };
}

async function erasure(over: Record<string, unknown> = {}) {
  seq += 1;
  const row = await prisma.pendingErasure.create({
    data: {
      subjectEmail: `gone${seq}.person@example.test`,
      documentNumber: `INV-2026-00000${seq}`,
      executableAt: new Date(Date.now() + 30 * day),
      ...over,
    } as never,
  });
  return row;
}

const ids = (res: { json: () => { requests: { id: string }[] } }) =>
  res.json().requests.map((r) => r.id);

describe("GET /admin/privacy/requests — what people asked of the instance", () => {
  it("S1 lists exports and postponed erasures together, newest first, each with its status and due date", async () => {
    const H = await operator();
    const old = await exportRequest({
      createdAt: new Date(Date.now() - 3 * day),
      expiresAt: new Date(Date.now() + 4 * day),
      completedAt: new Date(Date.now() - 2 * day),
    });
    const pending = await erasure({ requestedAt: new Date(Date.now() - day) });
    const fresh = await exportRequest({ status: "PENDING" });

    const res = await get(H, BASE);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(ids(res)).toEqual([fresh.row.id, pending.id, old.row.id]);
    expect(res.json()).toMatchObject({ total: 3, page: 1 });
    const byId = new Map(res.json().requests.map((r: { id: string }) => [r.id, r]));
    expect(byId.get(old.row.id)).toMatchObject({
      kind: "export",
      status: "READY",
      userId: old.user.id,
      subject: null,
      overdue: false,
      documentNumber: null,
    });
    expect(byId.get(pending.id)).toMatchObject({
      kind: "erasure",
      status: "PENDING",
      subject: expect.stringMatching(/^g\*\*\*@example\.test$/),
      documentNumber: pending.documentNumber,
      completedAt: null,
      overdue: false,
    });
    expect(res.body).not.toContain("gone");
    expect(res.body).not.toContain("person");
    expectNoPii(res.json());
  });

  it("S2 an erasure past its date and not carried out is overdue, and a discharged one is not", async () => {
    const H = await operator();
    const late = await erasure({ executableAt: new Date(Date.now() - 2 * day) });
    const done = await erasure({
      executableAt: new Date(Date.now() - 5 * day),
      dischargedAt: new Date(Date.now() - day),
    });
    const res = await get(H, BASE);
    const rows = new Map(res.json().requests.map((r: { id: string }) => [r.id, r]));
    expect(rows.get(late.id)).toMatchObject({ status: "PENDING", overdue: true });
    expect(rows.get(done.id)).toMatchObject({ status: "DISCHARGED", overdue: false });
  });

  it("S3 filters by kind, status, person and due date, each with the filtered total", async () => {
    const H = await operator();
    const a = await exportRequest({ status: "FAILED", expiresAt: new Date(Date.now() + 2 * day) });
    const b = await exportRequest({ status: "READY", expiresAt: new Date(Date.now() + 20 * day) });
    const c = await erasure({ executableAt: new Date(Date.now() + day) });
    const d = await erasure({ dischargedAt: new Date() });

    expect(ids(await get(H, `${BASE}?kind=erasure`)).sort()).toEqual([c.id, d.id].sort());
    expect(ids(await get(H, `${BASE}?kind=export`)).sort()).toEqual([a.row.id, b.row.id].sort());
    expect(ids(await get(H, `${BASE}?status=FAILED`))).toEqual([a.row.id]);
    expect(ids(await get(H, `${BASE}?status=DISCHARGED`))).toEqual([d.id]);
    const pendingOnly = await get(H, `${BASE}?status=PENDING&kind=erasure`);
    expect(ids(pendingOnly)).toEqual([c.id]);
    expect(pendingOnly.json().total).toBe(1);
    expect(ids(await get(H, `${BASE}?userId=${b.user.id}`))).toEqual([b.row.id]);
    const cutoff = encodeURIComponent(new Date(Date.now() + 5 * day).toISOString());
    expect(ids(await get(H, `${BASE}?dueBefore=${cutoff}`)).sort()).toEqual(
      [a.row.id, c.id].sort(),
    );
    // A status the other kind has not is not a mixed answer: an export cannot be DISCHARGED.
    expect(ids(await get(H, `${BASE}?kind=export&status=DISCHARGED`))).toEqual([]);
  });

  it("S4 pages across the two kinds, and answers an empty set with a 200", async () => {
    const H = await operator();
    expect((await get(H, BASE)).json()).toMatchObject({ requests: [], total: 0 });
    const first = await exportRequest({ createdAt: new Date(Date.now() - 4 * day) });
    const second = await erasure({ requestedAt: new Date(Date.now() - 3 * day) });
    const third = await exportRequest({ createdAt: new Date(Date.now() - 2 * day) });
    const fourth = await erasure({ requestedAt: new Date(Date.now() - day) });

    const p1 = await get(H, `${BASE}?pageSize=3`);
    expect(ids(p1)).toEqual([fourth.id, third.row.id, second.id]);
    const p2 = await get(H, `${BASE}?pageSize=3&page=2`);
    expect(ids(p2)).toEqual([first.row.id]);
    expect(p2.json().total).toBe(4);
    expectValidationError(await get(H, `${BASE}?kind=deletion`), "kind");
    expectValidationError(await get(H, `${BASE}?status=LOST`), "status");
    expectValidationError(await get(H, `${BASE}?dueBefore=soon`), "dueBefore");
    expectValidationError(await get(H, `${BASE}?pageSize=500`), "pageSize");
    // A date-time the schema admits and no clock has, and a page past what is read.
    for (const query of ["dueBefore=2026-12-01T23:59:60Z", "page=100000&pageSize=100"]) {
      expectError(await get(H, `${BASE}?${query}`), 400);
    }
    expectValidationError(await get(H, `${BASE}?email=a@b.c`));
  });

  it("S5 🔴 refuses an operator acting in another organisation, and shows them no row", async () => {
    await exportRequest();
    await erasure();
    const org = await prisma.organization.create({ data: { key: "org-p", name: "P" } });
    const outsider = await asOperatorIn(app, org, ["users:manage"]);
    const res = await get(outsider.headers, BASE);
    expect(expectError(res, 403).key).toBe("privacy.requests_instance_only");
    expect(res.body).not.toContain("example.test");
  });

  it("S6 is closed to the anonymous, to a bad token and to an operator without users", async () => {
    expectError(await get({}, BASE), 401);
    expectError(await get(GARBAGE, BASE), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, BASE), 403);
    // Holding a neighbouring read (the media library) is not holding this one.
    const media = await asAdminWithCapability(app, ["media:read"]);
    expectError(await get({ cookie: media.cookie }, BASE), 403);
  });
});
