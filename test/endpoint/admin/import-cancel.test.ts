import { Readable } from "node:stream";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * Stopping a running import (#274), through the endpoint, against the real
 * database and a real BullMQ queue. The stop is asked from INSIDE a chosen row,
 * so where the run is when it arrives is decided here and not by a delay.
 */
const objects = new Map<string, Buffer>();
const storage = {
  put: async ({ body, key }: { body: Buffer; key: string }) => {
    objects.set(key, body);
    return key;
  },
  getObject: async (key: string) => ({ body: Readable.from(objects.get(key)!) }),
  delete: async (key: string) => void objects.delete(key),
} as unknown as MediaStorage;
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

// Every row of the redirects importer asks this before it is written.
const insideRow = vi.hoisted(() => ({
  hook: null as null | ((sourcePath: string) => Promise<void>),
}));
vi.mock("../../../src/services/seo/redirect.service.js", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("../../../src/services/seo/redirect.service.js")>();
  return {
    ...real,
    assertNoRedirectLoop: async (...args: Parameters<typeof real.assertNoRedirectLoop>) => {
      await insideRow.hook?.(args[0]);
      return real.assertNoRedirectLoop(...args);
    },
  };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin, asUser } = await import("../../helpers/actors.js");
const { transferRunQueue } = await import("../../../src/lib/queue/queues.js");
const { QueueName } = await import("../../../src/lib/queue/queue-names.js");
const { runTransferJob } = await import("../../../src/lib/queue/workers/transfer-run.worker.js");
const { getImporter } = await import("../../../src/services/import/registry.js");
const { PROGRESS_BATCH } = await import("../../../src/services/import/apply.js");

const KEY = "seo.redirects";
const ROWS = PROGRESS_BATCH * 2 + 50;
/** Between two looks: the run finds the stop at the end of its first batch. */
const ASK_AT = PROGRESS_BATCH - 50;

let app: FastifyInstance;
let who: Awaited<ReturnType<typeof asAdmin>>;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await transferRunQueue.obliterate({ force: true });
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  await transferRunQueue.obliterate({ force: true });
  objects.clear();
  who = await asAdmin(app);
});
afterEach(() => {
  insideRow.hook = null;
});

const post = (url: string, payload?: object, cookie = who.cookie) =>
  app.inject({ method: "POST", url, headers: { cookie }, ...(payload ? { payload } : {}) });
const cancel = (id: string) => post(`/admin/imports/jobs/${id}/cancel`);
const jobOf = (id: string) => prisma.transferJob.findUniqueOrThrow({ where: { id } });
const cancelAudits = (id: string) =>
  prisma.auditLog.count({ where: { action: "import.cancel", targetId: id } });

async function uploaded(): Promise<string> {
  const { columns } = getImporter(KEY)!;
  const line = (n: number) =>
    columns
      .map(({ key }) =>
        key === "sourcePath"
          ? `/from-${n}`
          : key === "target"
            ? `/to-${n}`
            : ({ statusCode: "301", enabled: "true" }[key] ?? ""),
      )
      .join(",");
  const csv = [
    columns.map(({ label }) => label).join(","),
    ...Array.from({ length: ROWS }, (_, index) => line(index + 1)),
  ].join("\r\n");
  const boundary = "----cancel";
  const res = await app.inject({
    method: "POST",
    url: `/admin/imports/${KEY}`,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
    payload:
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="r.csv"\r\n` +
      `Content-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--\r\n`,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().job.id as string;
}

async function previewed(id: string): Promise<string> {
  const res = await post(`/admin/imports/jobs/${id}/preview`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().previewToken as string;
}

/** Let a real worker take the one job on the queue, and say how the queue saw it end. */
async function work(): Promise<string> {
  const worker = new Worker(QueueName.TransferRun, (job) => runTransferJob(job.data), {
    connection: new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null }),
  });
  try {
    return await new Promise((resolve) => {
      worker.on("completed", () => resolve("completed"));
      worker.on("failed", (_job, error) => resolve(`failed: ${error.message}`));
    });
  } finally {
    await worker.close();
  }
}

/** Run `during` once, from inside the row whose source is `/from-<row>`. */
function atRow(row: number, during: () => Promise<unknown>) {
  insideRow.hook = async (sourcePath) => {
    if (sourcePath !== `/from-${row}`) return;
    insideRow.hook = null;
    await during();
  };
}

describe("POST /admin/imports/jobs/{id}/cancel — stop a running import", () => {
  it("🔴 a preview stops and can be asked for again", async () => {
    const id = await uploaded();
    expect((await post(`/admin/imports/jobs/${id}/preview?background=true`)).statusCode).toBe(202);
    const answers: unknown[] = [];
    atRow(ASK_AT, async () => {
      // Twice, as a second click is: asked once, audited once.
      answers.push((await cancel(id)).json(), (await cancel(id)).json());
    });
    expect(await work()).toBe("completed");

    expect(answers).toEqual([{ cancelled: true }, { cancelled: true }]);
    expect(await jobOf(id)).toMatchObject({
      status: "QUEUED",
      errorKey: "transfer.import.cancelled",
      previewTokenHash: null,
      previewSummary: null,
    });
    expect(await cancelAudits(id)).toBe(1);

    // The stop was asked of that run only: the next one goes to its end.
    expect((await post(`/admin/imports/jobs/${id}/preview?background=true`)).statusCode).toBe(202);
    expect(await work()).toBe("completed");
    expect(await jobOf(id)).toMatchObject({ status: "PREVIEWED", errorKey: null, rowCount: ROWS });
  });

  it("🔴 an all-or-nothing apply rolls back, and its token stays spent", async () => {
    const id = await uploaded();
    const previewToken = await previewed(id);
    await post(`/admin/imports/jobs/${id}/apply?background=true`, { previewToken });
    atRow(ASK_AT, () => cancel(id));
    expect(await work()).toBe("completed");

    expect(await prisma.redirect.count()).toBe(0);
    expect(await jobOf(id)).toMatchObject({
      status: "FAILED",
      errorKey: "transfer.import.cancelled",
      importResult: null,
    });
    const again = await post(`/admin/imports/jobs/${id}/apply`, { previewToken });
    expect([again.statusCode, again.json().error.key]).toEqual([
      400,
      "transfer.import.preview.not_previewed",
    ]);
    // Nothing runs any more, so there is nothing to stop.
    expect((await cancel(id)).json()).toEqual({ cancelled: false });
    // Nothing was written, so the same upload is previewed and applied again, to its end.
    const fresh = await previewed(id);
    const whole = await post(`/admin/imports/jobs/${id}/apply`, { previewToken: fresh });
    expect(whole.json()).toMatchObject({ counts: { created: ROWS } });
  });

  it("🔴 a best-effort apply keeps the rows it had applied, and says it was stopped", async () => {
    const id = await uploaded();
    const previewToken = await previewed(id);
    await post(`/admin/imports/jobs/${id}/apply?background=true`, {
      previewToken,
      mode: "best_effort",
    });
    atRow(ASK_AT, () => cancel(id));
    expect(await work()).toBe("completed");

    expect(await prisma.redirect.count()).toBe(PROGRESS_BATCH);
    const read = await app.inject({
      method: "GET",
      url: `/admin/exports/jobs/${id}`,
      headers: { cookie: who.cookie },
    });
    expect(read.json().job).toMatchObject({
      status: "READY",
      importResult: { cancelled: true, counts: { created: PROGRESS_BATCH, failed: 0 } },
    });
    // The ledger has them, so what was written can be found.
    expect(await prisma.transferTouchedRecord.count({ where: { jobId: id } })).toBe(PROGRESS_BATCH);
  });

  it("🔴 stopped while it waits in the queue, no row is tried", async () => {
    const id = await uploaded();
    const previewToken = await previewed(id);
    await post(`/admin/imports/jobs/${id}/apply?background=true`, {
      previewToken,
      mode: "best_effort",
    });
    // From the job list, whose route is the exports' own.
    expect((await post(`/admin/exports/jobs/${id}/cancel`)).json()).toEqual({ cancelled: true });
    expect(await work()).toBe("completed");
    expect(await prisma.redirect.count()).toBe(0);
    expect(await jobOf(id)).toMatchObject({ status: "FAILED" });
    expect(await cancelAudits(id)).toBe(1);
  });

  it("🔴 an apply in a request is stopped from another tab, and answers 409", async () => {
    const id = await uploaded();
    const previewToken = await previewed(id);
    atRow(ASK_AT, () => cancel(id));
    const res = await post(`/admin/imports/jobs/${id}/apply`, { previewToken });
    expect([res.statusCode, res.json().error.key]).toEqual([409, "transfer.import.cancelled"]);
    expect(await prisma.redirect.count()).toBe(0);
  });

  it("asked on the last row, a best-effort run is whole and does not say it was stopped", async () => {
    const id = await uploaded();
    const previewToken = await previewed(id);
    atRow(ROWS, () => cancel(id));
    const res = await post(`/admin/imports/jobs/${id}/apply`, {
      previewToken,
      mode: "best_effort",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).not.toHaveProperty("cancelled");
    expect(await prisma.redirect.count()).toBe(ROWS);
  });

  it("nothing running answers false and leaves no mark; somebody else's job is a 404", async () => {
    const id = await uploaded();
    expect((await cancel(id)).json()).toEqual({ cancelled: false });
    await previewed(id);
    expect((await cancel(id)).json()).toEqual({ cancelled: false });
    expect(await jobOf(id)).toMatchObject({ status: "PREVIEWED", cancelRequestedAt: null });
    expect(await cancelAudits(id)).toBe(0);

    const url = `/admin/imports/jobs/${id}/cancel`;
    expect((await post(url, undefined, (await asAdmin(app)).cookie)).statusCode).toBe(404);
    expect((await cancel("no-such-job")).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url })).statusCode).toBe(401);
    expect((await post(url, undefined, (await asUser(app)).cookie)).statusCode).toBe(403);
  });
});
