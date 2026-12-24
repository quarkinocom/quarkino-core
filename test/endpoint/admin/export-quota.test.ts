import type { FastifyInstance } from "fastify";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { collectStream } from "../../helpers/storage.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * `GET /admin/exports/quota` — who may ask about whom (M56 T56.5, #379, AC9).
 *
 * The interesting failure on this route is not a leak of rows; the response
 * carries counts and exporter keys and no data at all. It is the QUIET
 * SUBSTITUTION: a caller naming somebody else's id and receiving their own
 * figure back, labelled with the id they asked about. That reads as a working
 * answer, and a manager would act on it.
 *
 * So the refusal is asserted as a 403 and the figure is asserted to be the
 * OTHER operator's, never merely "a number".
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

/** The ceiling is soft, so AC17 has to run a real export past it and collect the file. */
const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key?: string }) => {
    objects.set(key ?? "media/0.bin", body);
    return key ?? "media/0.bin";
  },
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  getObject: async (key: string) => ({
    body: Readable.from(objects.get(key) ?? Buffer.alloc(0)),
    contentLength: objects.get(key)?.length,
  }),
  delete: async (key: string) => {
    objects.delete(key);
  },
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asGuest, asUser } = await import("../../helpers/actors.js");
const { ROOT_ORGANIZATION_ID } = await import("../../../src/services/organization/constants.js");
const { runExport } = await import("../../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../../src/services/authz/permission-resolver.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

async function completedExport(operatorId: string, rowCount: number, organizationId?: string) {
  return prisma.transferJob.create({
    data: {
      direction: "EXPORT",
      status: "READY",
      format: "CSV",
      definitionKey: "people.customers",
      requestedById: operatorId,
      organizationId: organizationId ?? ROOT_ORGANIZATION_ID,
      rowCount,
      finishedAt: new Date(),
    },
  });
}

const ask = (cookie: string, query = "") =>
  app.inject({ method: "GET", url: `/admin/exports/quota${query}`, headers: { cookie } });

describe("GET /admin/exports/quota", () => {
  it("refuses a caller with no session", async () => {
    const guest = asGuest();
    const res = await app.inject({
      method: "GET",
      url: "/admin/exports/quota",
      headers: guest.cookie ? { cookie: guest.cookie } : {},
    });
    expect(res.statusCode).toBe(401);
  });

  it("refuses a CUSTOMER session with 403", async () => {
    const user = await asUser(app);
    expect((await ask(user.cookie)).statusCode).toBe(403);
  });

  it("🔴 S13 says how many exports an hour are accepted, and that is what the route enforces (#222)", async () => {
    const me = await asAdmin(app, ["orders:manage"]);
    const { requestLimit } = (await ask(me.cookie)).json();
    expect(requestLimit).toEqual({ max: expect.any(Number), timeWindow: "1 hour" });

    const request = () =>
      app.inject({
        method: "POST",
        url: "/admin/exports/",
        headers: { cookie: me.cookie },
        // Refused by the schema, and counted all the same: the limiter runs first.
        payload: {},
      });
    for (let sent = 0; sent < requestLimit.max; sent += 1) {
      expect((await request()).statusCode, `request ${sent + 1}`).toBe(400);
    }
    expect((await request()).statusCode).toBe(429);
  });

  it("answers the caller's OWN figure with no extra permission", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    await completedExport(me.id, 1_234);

    const res = await ask(me.cookie);

    expect(res.statusCode).toBe(200);
    // "Show me what I did" is not supervision, so it costs nothing beyond
    // being an administrator at all.
    expect(res.json()).toMatchObject({
      operatorId: me.id,
      rows: 1234,
      jobs: 1,
      threshold: 10000,
      periodDays: 30,
      exceeded: false,
      definitionKeys: ["people.customers"],
    });
  });

  it("says `exceeded` without anything having been refused", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    await completedExport(me.id, 20_000);

    const body = (await ask(me.cookie)).json();

    // The flag reports a standing, not an enforcement. Every export that
    // produced these rows completed, and the next one will too.
    expect(body.exceeded).toBe(true);
    expect(body.rows).toBe(20000);
  });

  it("accepts the caller naming their OWN id", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    await completedExport(me.id, 500);

    const res = await ask(me.cookie, `?ownerId=${me.id}`);

    expect(res.statusCode).toBe(200);
    expect(res.json().rows).toBe(500);
  });

  it("🔒 REFUSES a caller naming another operator without the supervision permission", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    const them = await asAdmin(app, ["content:manage"]);
    await completedExport(them.id, 9_999);
    await completedExport(me.id, 1);

    const res = await ask(me.cookie, `?ownerId=${them.id}`);

    // 403, and NOT 200 carrying my own figure under their id. A quiet
    // substitution here is worse than a refusal: it answers a question about a
    // colleague with a number that has nothing to do with them.
    expect(res.statusCode).toBe(403);
  });

  it("🔒 answers another operator's figure for a caller who HOLDS supervision", async () => {
    const them = await asAdmin(app, ["content:manage"]);
    await completedExport(them.id, 7_000);
    // Minted, not resolved from a system role: `supervision:read` is
    // UNASSIGNED_BY_DEFAULT on purpose, so granting it is an act somebody
    // performs. A test that could not build an operator holding it would be
    // asserting that a string exists in a catalog.
    const boss = await asAdminWithCapability(app, ["users:manage", "supervision:read"]);
    await completedExport(boss.id, 3);

    const res = await ask(boss.cookie, `?ownerId=${them.id}`);

    expect(res.statusCode).toBe(200);
    // THEIR number, not the caller's — the assertion the substitution failure
    // would break while still answering 200.
    expect(res.json()).toMatchObject({ operatorId: them.id, rows: 7000 });
  });

  it("🔒 the organisation reach still applies under the supervision gate", async () => {
    const org = await prisma.organization.create({
      data: { name: "Elsewhere Ltd", key: `elsewhere-${process.pid}` },
    });
    const them = await asAdmin(app, ["content:manage"]);
    await completedExport(them.id, 8_000, org.id);
    const boss = await asAdminWithCapability(app, ["users:manage", "supervision:read"]);

    const res = await ask(boss.cookie, `?ownerId=${them.id}`);

    // Passing the supervision gate is not being granted a wider reach. An
    // own-org supervisor asking about work done inside another company gets
    // zero — the same answer as an operator who does not exist, which is what
    // keeps a filter from becoming a way to widen.
    expect(res.statusCode).toBe(200);
    expect(res.json().rows).toBe(0);
  });

  it("🔒 returns no storage key, no token and no filter values", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    await prisma.transferJob.create({
      data: {
        direction: "EXPORT",
        status: "READY",
        format: "CSV",
        definitionKey: "people.customers",
        requestedById: me.id,
        organizationId: ROOT_ORGANIZATION_ID,
        rowCount: 10,
        finishedAt: new Date(),
        objectKey: "exports/secret-object-key.csv",
        tokenHash: "a".repeat(64),
        filters: { email: "identifiable@example.test" },
      },
    });

    const raw = (await ask(me.cookie)).body;

    // Asserted on the BYTES. A report about disclosures must not become one:
    // the filters an operator exported by are as identifying as the rows.
    expect(raw).not.toContain("secret-object-key");
    expect(raw).not.toContain("a".repeat(64));
    expect(raw).not.toContain("identifiable@example.test");
  });

  it("rejects an unknown query parameter rather than ignoring it", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    expect((await ask(me.cookie, "?operatorId=someone")).statusCode).toBe(400);
  });

  it("has no write route beside it", async () => {
    const me = await asAdmin(app, ["content:manage"]);
    for (const method of ["POST", "PATCH", "DELETE"] as const) {
      const res = await app.inject({
        method,
        url: "/admin/exports/quota",
        headers: { cookie: me.cookie },
        payload: {},
      });
      // A quota nobody can reset from the API is a quota an operator cannot
      // clear the evening before taking something out.
      expect(res.statusCode).toBe(404);
    }
  });
});

/**
 * How the figure is built (T30.110 AC14–AC17).
 *
 * The three properties below are the ones an extraction walks around, and each
 * is a different mistake: a per-export reading is defeated by asking ten times,
 * a reading that counts attempts punishes an operator whose export failed, and
 * a calendar window is a date somebody can simply wait for. The integration
 * suite asserts them over `exportQuotaStatus`; these assert the same three
 * through the endpoint an operator actually reads, because the figure is only
 * a control if the number on the screen has them.
 */
describe("GET /admin/exports/quota — what the figure counts, and over what window", () => {
  /** A completed export finished `daysAgo` days back. */
  async function completedAt(operatorId: string, rowCount: number, daysAgo: number) {
    return prisma.transferJob.create({
      data: {
        direction: "EXPORT",
        status: "READY",
        format: "CSV",
        definitionKey: "people.customers",
        requestedById: operatorId,
        organizationId: ROOT_ORGANIZATION_ID,
        rowCount,
        finishedAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000),
      },
    });
  }

  it("🔴 accumulates across exports — ten of 1,100 cross the threshold, one of 900 does not", async () => {
    // AC14, and the whole reason the rule is cumulative. A per-export ceiling
    // is defeated by asking ten times, which every published account of
    // volume-based detection says plainly.
    const small = await asAdmin(app, ["content:manage"]);
    await completedExport(small.id, 900);
    const under = (await ask(small.cookie)).json();
    expect(under.rows).toBe(900);
    expect(under.exceeded).toBe(false);

    const many = await asAdmin(app, ["content:manage"]);
    for (let i = 0; i < 10; i += 1) await completedExport(many.id, 1_100);
    const over = (await ask(many.cookie)).json();
    expect(over.jobs).toBe(10);
    expect(over.rows).toBe(11_000);
    expect(over.exceeded, "ten exports of 1,100 cross a 10,000 threshold").toBe(true);
  });

  it("🔴 counts only READY jobs — a cancelled or failed export disclosed nothing", async () => {
    // AC15. A run that produced no file must not push anybody over a
    // threshold: the alert would be about a disclosure that did not happen,
    // and an operator whose export crashed would be the one investigated.
    const me = await asAdmin(app, ["content:manage"]);
    await completedExport(me.id, 1_000);
    for (const status of ["CANCELLED", "FAILED", "QUEUED", "RUNNING"] as const) {
      await prisma.transferJob.create({
        data: {
          direction: "EXPORT",
          status,
          format: "CSV",
          definitionKey: "people.customers",
          requestedById: me.id,
          organizationId: ROOT_ORGANIZATION_ID,
          rowCount: 50_000,
          finishedAt: new Date(),
        },
      });
    }

    const body = (await ask(me.cookie)).json();
    expect(body.rows, "only the one READY job contributes").toBe(1_000);
    expect(body.jobs).toBe(1);
    expect(body.exceeded).toBe(false);
  });

  it("🔴 measures a ROLLING window, asserted at the boundary", async () => {
    // AC16. A calendar reset hands everybody a clean slate on the first, which
    // is a date an extraction can wait for. Asserted at the edge because a
    // window that is merely "about a month" passes any test set well inside it.
    const me = await asAdmin(app, ["content:manage"]);
    await completedAt(me.id, 4_000, 29);
    await completedAt(me.id, 5_000, 31);

    const body = (await ask(me.cookie)).json();
    expect(body.periodDays).toBe(30);
    expect(body.rows, "the 29-day-old export is inside, the 31-day-old one is not").toBe(4_000);
    expect(body.jobs).toBe(1);
    // `since` is returned so the number is interpretable, and it must agree
    // with the window that produced it rather than being a separate opinion.
    const since = new Date(body.since).getTime();
    expect(Date.now() - since).toBeGreaterThan(29.5 * 24 * 60 * 60 * 1000);
    expect(Date.now() - since).toBeLessThan(30.5 * 24 * 60 * 60 * 1000);
  });

  it("🔴 crossing the threshold does not refuse the export — the file is still collected", async () => {
    // AC17, and this is the owner's ruling rather than an implementation
    // detail: the control here is VISIBILITY, not refusal. The previous test
    // of this asserted `exceeded` and stated "nothing was refused" in a
    // comment; what follows actually runs an export from over the line and
    // takes the file.
    const me = await asAdminWithCapability(app, ["orders:manage"]);
    await completedExport(me.id, 20_000);
    expect((await ask(me.cookie)).json().exceeded, "the premise: already over").toBe(true);

    await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: "Q-1",
        email: "q-1@buyer.test",
        currency: "EUR",
        subtotalCents: 1_000,
        totalCents: 1_220,
        netCents: 1_000,
        vatCents: 220,
        paidAt: new Date(),
        paymentStatus: "PAID",
      },
    });

    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: me.cookie },
      payload: { definitionKey: "commerce.orders" },
    });
    expect(created.statusCode, "the request is accepted from over the line").toBe(202);

    const result = await runExport(created.json().job.id, {
      id: me.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(me.id),
    });
    expect(result.status, "the job still reaches READY").toBe("READY");

    const download = await app.inject({
      method: "GET",
      url: `/admin/exports/download/${result.token}`,
      headers: { cookie: me.cookie },
    });
    expect(download.statusCode, "and the operator still collects it").toBe(200);
    expect(download.rawPayload.length).toBeGreaterThan(0);
  });
});
