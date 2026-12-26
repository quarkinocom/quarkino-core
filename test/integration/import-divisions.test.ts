import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";

/**
 * The divisions import: an operator's own places, from a spreadsheet.
 *
 * Driven through the engine the routes run (`parseImportFile`, `previewImport`,
 * `applyImport`) with the column set the routes resolve, which carries one
 * `name_<locale>` column per enabled language; and once end to end through the
 * routes, with the sample the docs ship.
 *
 * The cases that matter most are the ones a quiet failure would hide: a
 * re-import that writes nothing, a province that binds to the kernel's rather
 * than doubling it, and a place an operator edited in the panel that a later
 * file leaves alone.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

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
  delete: async (key: string) => void objects.delete(key),
  publicUrl: (key: string) => `/media/${key}`,
} as unknown as MediaStorage;

vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { plantIran, namesOf, bySource, applyPacksWith, fixturePack } =
  await import("../helpers/division-packs.js");
const { asAdminWithCapability } = await import("../helpers/actors.js");
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { getImporter } = await import("../../src/services/import/registry.js");
const { assertApplyNotBlocking } = await import("../../src/services/import/run-job.js");
const { failStuckTransfers, TRANSFER_RUNNING_STALE_MS } =
  await import("../../src/services/export/stuck-transfers.js");
const { runTransferJob } = await import("../../src/lib/queue/workers/transfer-run.worker.js");
const { transferRunQueue } = await import("../../src/lib/queue/queues.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport, MAX_SKIPS_PER_REASON } = await import("../../src/services/import/apply.js");
const { lockTree } = await import("../../src/repositories/geo/division.repository.js");
const { DIVISION_SKIP } = await import("../../src/services/import/definitions/divisions.import.js");
const { resolveImportColumns } = await import("../../src/services/import/dynamic-columns.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { updateDivisionForAdmin, deleteDivisionForAdmin, translateDivisionForAdmin } =
  await import("../../src/services/geo/division-admin.service.js");
const { enDivisionImports } = await import("../../src/i18n/messages/en/division-imports.js");
const { faDivisionImports } = await import("../../src/i18n/messages/fa/division-imports.js");

const SAMPLE = new URL("../../docs/imports/divisions-sample.csv", import.meta.url);
const KEY = "geo.divisions";

let app: FastifyInstance;
let tree: Awaited<ReturnType<typeof plantIran>>;
let who: Awaited<ReturnType<typeof asAdminWithCapability>>;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  tree = await plantIran(["IR-23", "IR-10"]);
  who = await asAdminWithCapability(app, ["settings:manage"]);
});

async function actor() {
  return {
    id: who.user.id,
    organizationId: ROOT_ORGANIZATION_ID,
    grants: await resolvePermissions(who.user.id),
  };
}

/** The importer with the columns a route resolves for this operator. */
async function importer() {
  const scope = resolveExportScope(getExporter(KEY)!, await actor());
  return resolveImportColumns(getImporter(KEY)!, {}, scope, (await actor()).grants);
}

async function contextFor() {
  return { scope: resolveExportScope(getExporter(KEY)!, await actor()), now: new Date() };
}

const HEADER = ["key", "parent", "level", "name", "name_fa", "iso", "latitude", "longitude"];

function csv(rows: Record<string, string>[]): Buffer {
  const cell = (value: string) =>
    /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  const body = rows.map((row) => HEADER.map((column) => cell(row[column] ?? "")).join(","));
  return Buffer.from(`${HEADER.join(",")}\r\n${body.join("\r\n")}\r\n`, "utf8");
}

async function run(file: Buffer, mode: "best_effort" | "all_or_nothing" = "best_effort") {
  const resolved = await importer();
  const parsed = await parseImportFile(file, "csv", resolved);
  const preview = await previewImport(resolved, parsed, await contextFor());
  const applied = await applyImport(resolved, parsed, await contextFor(), { mode });
  return { parsed, preview, applied };
}

const province = (over: Record<string, string> = {}) => ({
  key: "teh",
  parent: "IR",
  level: "PROVINCE",
  name: "Tehran",
  name_fa: "تهران",
  iso: "IR-23",
  ...over,
});
const city = (over: Record<string, string> = {}) => ({
  key: "teh-rey",
  parent: "teh",
  level: "CITY",
  name: "Rey",
  name_fa: "ری",
  latitude: "35.5967",
  longitude: "51.4343",
  ...over,
});

/** One row refused: its column and its message key. */
async function refusal(rows: Record<string, string>[]) {
  const { preview, applied } = await run(csv(rows));
  expect(preview.counts.error).toBeGreaterThan(0);
  const failure = applied.failures.at(-1)!;
  return failure.errors.map((error) => ({ column: error.column, key: error.key }));
}

describe("the shipped sample", () => {
  it("previews with no error, and writes twelve places, ten of them new", async () => {
    const file = await readFile(SAMPLE);
    const { preview, applied } = await run(file);
    expect(preview.counts).toMatchObject({ error: 0, create: 10, update: 2 });
    // The two provinces are the kernel's, bound by ISO code, and gain their keys.
    expect(applied.counts).toMatchObject({ created: 10, updated: 2, failed: 0 });
    expect(await prisma.division.count({ where: { level: "PROVINCE" } })).toBe(2);

    const tajrish = await bySource("custom:teh-tehran-tajrish");
    const tehranCity = await bySource("custom:teh-tehran");
    const tehranProvince = tree.provinces.get("IR-23")!;
    expect(tehranCity).toMatchObject({ level: "CITY", parentId: tehranProvince.id, depth: 3 });
    expect(tajrish).toMatchObject({
      level: "NEIGHBOURHOOD",
      parentId: tehranCity.id,
      depth: 4,
      path: `/${tree.asia.id}/${tree.iran.id}/${tehranProvince.id}/${tehranCity.id}/`,
      packKey: null,
    });
    expect(Number(tajrish.latitude)).toBe(35.8045);
    expect(await namesOf(tajrish.id)).toEqual({ name: "Tajrish", fa: "تجریش" });
  });

  it("is accepted end to end by the routes: upload, preview, apply", async () => {
    const file = await readFile(SAMPLE);
    const boundary = "----divisions";
    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${KEY}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="places.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        file,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    const jobId = created.json().job.id as string;
    const previewed = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview`,
      headers: { cookie: who.cookie },
    });
    expect(previewed.statusCode).toBe(200);
    expect(previewed.json().summary.counts).toMatchObject({ create: 10, update: 2, error: 0 });
    expect(previewed.json().summary.extraColumns).toEqual([]);
    // A dry run writes nothing.
    expect(await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } })).toBe(
      0,
    );
    const applied = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply`,
      headers: { cookie: who.cookie },
      payload: { previewToken: previewed.json().previewToken },
    });
    expect(applied.statusCode, applied.body.slice(0, 300)).toBe(200);
    expect(await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } })).toBe(
      12,
    );
  });

  it("🔴 says a right went, in both phases of a background run, and writes nothing (#222)", async () => {
    const boundary = "----divisions";
    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${KEY}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="places.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        await readFile(SAMPLE),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    const jobId = created.json().job.id as string;
    await prisma.roleAssignment.deleteMany({ where: { userId: who.id } });
    await invalidateUser(who.id);

    for (const [phase, status] of [
      ["preview", "QUEUED"],
      ["apply", "FAILED"],
    ] as const) {
      // As a request leaves it for the worker.
      await prisma.transferJob.update({
        where: { id: jobId },
        data: { status: "RUNNING", progress: 0, errorKey: null },
      });
      await expect(runTransferJob({ jobId, phase })).rejects.toThrow();
      expect(
        await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } }),
        phase,
      ).toMatchObject({ status, errorKey: "transfer.import_forbidden" });
    }
    expect(await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } })).toBe(
      0,
    );
  });

  it("runs in the worker with background=true: progress on the job, the outcome read back from it", async () => {
    const file = await readFile(SAMPLE);
    const boundary = "----divisions";
    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${KEY}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="places.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        file,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    const jobId = created.json().job.id as string;
    const job = async () =>
      (
        await app.inject({
          method: "GET",
          url: `/admin/exports/jobs/${jobId}`,
          headers: { cookie: who.cookie },
        })
      ).json().job;
    const add = vi.mocked(transferRunQueue.add);
    add.mockClear();

    const previewing = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview?background=true`,
      headers: { cookie: who.cookie },
    });
    expect(previewing.statusCode, previewing.body.slice(0, 300)).toBe(202);
    const { previewToken } = previewing.json();
    expect(previewing.json().status).toBe("RUNNING");
    expect(add).toHaveBeenLastCalledWith(
      "run",
      { jobId, phase: "preview" },
      expect.objectContaining({ attempts: 1 }),
    );
    expect(await job()).toMatchObject({ status: "RUNNING", progress: 0, importPreview: null });
    // Until the worker has recorded the preview, its token applies nothing.
    const early = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply?background=true`,
      headers: { cookie: who.cookie },
      payload: { previewToken },
    });
    expect(early.statusCode).toBe(400);

    await runTransferJob(add.mock.calls.at(-1)![1] as { jobId: string; phase: "preview" });
    const previewed = await job();
    expect(previewed).toMatchObject({ status: "PREVIEWED", progress: 100, rowCount: 12 });
    expect(previewed.importPreview.counts).toMatchObject({ create: 10, update: 2, error: 0 });
    expect(await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } })).toBe(
      0,
    );

    const applying = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply?background=true`,
      headers: { cookie: who.cookie },
      payload: { previewToken, mode: "best_effort" },
    });
    expect(applying.statusCode, applying.body.slice(0, 300)).toBe(202);
    expect(add).toHaveBeenLastCalledWith(
      "run",
      { jobId, phase: "apply", mode: "best_effort" },
      expect.objectContaining({ attempts: 1 }),
    );
    const delivery = add.mock.calls.at(-1)![1] as { jobId: string; phase: "apply" };
    // A delivery of a job a worker already took (BullMQ puts a stalled one
    // back) runs nothing: the file is never applied twice.
    await prisma.transferJob.update({ where: { id: jobId }, data: { progress: 7 } });
    await runTransferJob(delivery);
    expect(await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } })).toBe(
      0,
    );
    expect(await job()).toMatchObject({ status: "RUNNING", progress: 7 });
    await prisma.transferJob.update({ where: { id: jobId }, data: { progress: 0 } });
    await runTransferJob(delivery);
    const done = await job();
    expect(done).toMatchObject({ status: "READY", progress: 100 });
    expect(done.importResult).toMatchObject({
      mode: "best_effort",
      counts: { created: 10, updated: 2, skipped: 0, failed: 0 },
      skips: [],
    });
    expect(await prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } })).toBe(
      12,
    );

    // The same file again, in the request: the reasons reach the client.
    const again = await app.inject({
      method: "POST",
      url: `/admin/imports/${KEY}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="places.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        file,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    const second = again.json().job.id as string;
    const previewedAgain = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${second}/preview`,
      headers: { cookie: who.cookie },
    });
    expect(previewedAgain.json().summary.samples.skip[0].reason).toEqual({
      key: DIVISION_SKIP.unchanged,
      column: "key",
    });
    const appliedAgain = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${second}/apply`,
      headers: { cookie: who.cookie },
      payload: { previewToken: previewedAgain.json().previewToken },
    });
    expect(appliedAgain.json().skips[0]).toEqual({
      rowNumber: 2,
      key: DIVISION_SKIP.unchanged,
      column: "key",
    });
    expect(appliedAgain.json().skipCounts).toEqual({ [DIVISION_SKIP.unchanged]: 12 });
  });

  it("has a template with a column per enabled language", async () => {
    const template = await app.inject({
      method: "GET",
      url: `/admin/imports/${KEY}/template`,
      headers: { cookie: who.cookie },
    });
    expect(template.statusCode).toBe(200);
    const [header] = template.body.replace(/^\ufeff/, "").split("\r\n");
    expect(header).toBe("Key,Parent,Level,Name,ISO code,Latitude,Longitude,Name (Persian)");
  });
});

describe("a preview and the panel", () => {
  it("previews while the panel holds the tree's lock: the preview writes nothing that stays", async () => {
    const resolved = await importer();
    const parsed = await parseImportFile(csv([province(), city()]), "csv", resolved);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const taken = new Promise<void>((resolve) => (locked = resolve));
    const panel = prisma.$transaction(
      async (tx) => {
        await lockTree(tx);
        locked();
        await held;
      },
      { timeout: 30_000 },
    );
    await taken;
    const outcome = await Promise.race([
      previewImport(resolved, parsed, await contextFor()).then((summary) => summary.counts),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 8_000)),
    ]);
    release();
    await panel;
    expect(outcome).toMatchObject({ create: 1, update: 1, error: 0 });
  });
});

describe("a preview's progress", () => {
  it("is told as the rows are decided, every PROGRESS_BATCH rows, below 100 until recorded", async () => {
    const rows = [
      province(),
      ...Array.from({ length: 449 }, (_, index) =>
        city({ key: `c-${index}`, name: `City ${index}`, name_fa: `شهر ${index}` }),
      ),
    ];
    const resolved = await importer();
    const parsed = await parseImportFile(csv(rows), "csv", resolved);
    const seen: number[] = [];
    const summary = await previewImport(resolved, parsed, await contextFor(), {
      onProgress: async (percent) => void seen.push(percent),
    });
    expect(summary.counts).toMatchObject({ create: 449, update: 1, error: 0 });
    expect(seen).toEqual([44, 88, 99]);
  });
});

describe("a re-import's skip reasons", () => {
  // The cap is the test's, so that going over it takes a handful of rows (#276).
  it("are kept per reason, so many unchanged rows never crowd out an edited one", async () => {
    expect(MAX_SKIPS_PER_REASON, "what a run lists where nobody says otherwise").toBe(200);
    const rows = [
      province(),
      ...Array.from({ length: 4 }, (_, index) =>
        city({ key: `c-${index}`, name: `City ${index}`, name_fa: `شهر ${index}` }),
      ),
    ];
    await run(csv(rows));
    await updateDivisionForAdmin((await bySource("custom:c-3")).id, { name: "Renamed" });
    const resolved = await importer();
    const parsed = await parseImportFile(csv(rows), "csv", resolved);
    const applied = await applyImport(resolved, parsed, await contextFor(), {
      mode: "best_effort",
      maxSkipsPerReason: 2,
    });
    expect(applied.skipCounts).toEqual({
      [DIVISION_SKIP.unchanged]: 4,
      [DIVISION_SKIP.edited]: 1,
    });
    expect(applied.skips.map(({ rowNumber, key }) => [rowNumber, key])).toEqual([
      [2, DIVISION_SKIP.unchanged],
      [3, DIVISION_SKIP.unchanged],
      [6, DIVISION_SKIP.edited],
    ]);
    expect(applied.skips.at(-1)).toMatchObject({ column: "name" });
  });
});

describe("an older system's columns", () => {
  it("are ignored and named, and the rest of the row is imported", async () => {
    const OLD = [
      "uuid",
      "slug",
      "capital_id",
      "language",
      "currency",
      "timezone",
      "country_code",
      "meta",
    ];
    const header = [...HEADER, ...OLD];
    const values = {
      ...province(),
      uuid: "u-1",
      slug: "tehran",
      capital_id: "8",
      language: "fa",
      currency: "IRR",
      timezone: "Asia/Tehran",
      country_code: "+98",
      meta: "{}",
    } as Record<string, string>;
    const file = Buffer.from(
      `${header.join(",")}\r\n${header.map((column) => values[column] ?? "").join(",")}\r\n`,
      "utf8",
    );
    const { preview, applied } = await run(file);
    expect(preview.extraColumns).toEqual(OLD);
    expect(applied.counts).toMatchObject({ updated: 1, failed: 0 });
  });
});

describe("re-importing", () => {
  it("writes nothing the second time", async () => {
    const file = await readFile(SAMPLE);
    await run(file);
    const before = await prisma.division.count();
    const ledger = await prisma.referenceDataLedger.findMany({ orderBy: { rowKey: "asc" } });
    const { preview, applied } = await run(file, "all_or_nothing");
    expect(preview.counts).toMatchObject({ create: 0, update: 0, skip: 12, error: 0 });
    expect(applied.counts).toMatchObject({ created: 0, updated: 0, skipped: 12, failed: 0 });
    // Each skipped row says why, with the row it is and the column it concerns.
    expect(applied.skips).toHaveLength(12);
    expect(applied.skips[0]).toEqual({ rowNumber: 2, key: DIVISION_SKIP.unchanged, column: "key" });
    expect(new Set(applied.skips.map((skip) => skip.key))).toEqual(
      new Set([DIVISION_SKIP.unchanged]),
    );
    expect(preview.samples.skip[0]!.reason).toEqual({
      key: DIVISION_SKIP.unchanged,
      column: "key",
    });
    expect(await prisma.division.count()).toBe(before);
    expect(await prisma.referenceDataLedger.findMany({ orderBy: { rowKey: "asc" } })).toEqual(
      ledger,
    );
  });

  it("reads back its own export unchanged", async () => {
    await run(await readFile(SAMPLE));
    const created = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: KEY },
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(202);
    await runExport(created.json().job.id, await actor());
    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: created.json().job.id },
    });
    const { applied } = await run(objects.get(job.objectKey!)!, "all_or_nothing");
    expect(applied.counts).toMatchObject({ created: 0, updated: 0, skipped: 12, failed: 0 });
  });

  it("moves an untouched place to what a newer file says", async () => {
    await run(csv([province(), city()]));
    const { applied } = await run(
      csv([province(), city({ name: "Shahr-e Rey", name_fa: "شهر ری", latitude: "35.6" })]),
    );
    expect(applied.counts).toMatchObject({ updated: 1, skipped: 1 });
    const rey = await bySource("custom:teh-rey");
    expect(await namesOf(rey.id)).toEqual({ name: "Shahr-e Rey", fa: "شهر ری" });
    expect(Number(rey.latitude)).toBe(35.6);
  });

  it("moves a place under a new parent, with the places under it", async () => {
    await run(
      csv([
        province(),
        province({ key: "isf", name: "Isfahan", name_fa: "اصفهان", iso: "IR-10" }),
        city(),
        city({ key: "rey-n", parent: "teh-rey", level: "NEIGHBOURHOOD", name: "Bazaar" }),
      ]),
    );
    const { applied } = await run(csv([city({ parent: "isf" })]));
    expect(applied.counts).toMatchObject({ updated: 1 });
    const isfahan = tree.provinces.get("IR-10")!;
    const rey = await bySource("custom:teh-rey");
    expect(rey).toMatchObject({ parentId: isfahan.id, depth: 3 });
    expect((await bySource("custom:rey-n")).path).toBe(`${rey.path}${rey.id}/`);
  });
});

describe("a pack installed with adopt over the import's places", () => {
  it("takes the import's city over, and a re-import skips it and still finds the places under it", async () => {
    const rows = [
      province(),
      city({
        key: "tehran-city",
        name: "Tehran",
        name_fa: "تهرانِ من",
        latitude: "",
        longitude: "",
      }),
      city({
        key: "darband",
        parent: "tehran-city",
        level: "NEIGHBOURHOOD",
        name: "Darband",
        name_fa: "دربند",
        latitude: "",
        longitude: "",
      }),
    ];
    await run(csv(rows));
    const place = await bySource("custom:tehran-city");
    expect((await applyPacksWith({ adopt: true }, fixturePack())).failed).toEqual([]);
    expect((await prisma.division.findUniqueOrThrow({ where: { id: place.id } })).sourceKey).toBe(
      "wd:Q10",
    );

    const { preview, applied } = await run(csv(rows), "all_or_nothing");
    expect(preview.counts).toMatchObject({ error: 0, create: 0, update: 0, skip: 3 });
    expect(applied.counts).toMatchObject({ created: 0, updated: 0, skipped: 3, failed: 0 });
    expect(applied.skips).toEqual([
      { rowNumber: 2, key: DIVISION_SKIP.unchanged, column: "key" },
      { rowNumber: 3, key: DIVISION_SKIP.adopted, column: "key" },
      { rowNumber: 4, key: DIVISION_SKIP.unchanged, column: "key" },
    ]);
    expect(await namesOf(place.id)).toEqual({ name: "Tehran", fa: "تهرانِ من" });
  });
});

describe("binding by ISO code", () => {
  it("binds a province to the kernel's and never duplicates it", async () => {
    const kernel = tree.provinces.get("IR-23")!;
    const { applied } = await run(
      csv([province({ name: "Ostan-e Tehran", latitude: "35.7", longitude: "51.4" })]),
    );
    expect(applied.counts).toMatchObject({ created: 0, updated: 1 });
    expect(await prisma.division.count({ where: { level: "PROVINCE" } })).toBe(2);
    const bound = await prisma.division.findUniqueOrThrow({ where: { id: kernel.id } });
    // The kernel's English name and coordinates are the tree's; the file adds its Persian name.
    expect(bound).toMatchObject({ sourceKey: "custom:teh", packKey: null, name: "Tehran" });
    expect(bound.latitude).toBeNull();
    expect(await namesOf(kernel.id)).toEqual({ name: "Tehran", fa: "تهران" });
  });

  it("binds a province that already has names in other languages, and keeps them", async () => {
    const kernel = tree.provinces.get("IR-23")!;
    await prisma.translation.create({
      data: {
        entityType: "division",
        entityId: kernel.id,
        field: "name",
        locale: "fa",
        value: "استان تهران",
      },
    });
    const { applied } = await run(csv([province(), city()]));
    expect(applied.counts).toMatchObject({ created: 1, updated: 1, failed: 0 });
    expect(await namesOf(kernel.id)).toEqual({ name: "Tehran", fa: "استان تهران" });
    // Once bound, the province is skipped because it keeps its own names.
    const again = await run(csv([province(), city()]));
    expect(again.applied.skips[0]).toEqual({
      rowNumber: 2,
      key: DIVISION_SKIP.ownNames,
      column: "name_fa",
    });
    expect((await bySource("custom:teh-rey")).parentId).toBe(kernel.id);
  });

  it("refuses a province another key already names", async () => {
    await run(csv([province()]));
    expect(await refusal([province({ key: "tehran-2" })])).toEqual([
      { column: "iso", key: "transfer.import.division.iso_taken" },
    ]);
  });

  it("binds a place typed into the panel under the same parent, with the same name", async () => {
    const kernel = tree.provinces.get("IR-23")!;
    const typed = await prisma.division.create({
      data: {
        level: "CITY",
        name: "Rey",
        parentId: kernel.id,
        path: `/${tree.asia.id}/${tree.iran.id}/${kernel.id}/`,
        depth: 3,
      },
    });
    const { applied } = await run(csv([province(), city()]));
    expect(applied.counts).toMatchObject({ created: 0, updated: 2 });
    expect(await prisma.division.findUniqueOrThrow({ where: { id: typed.id } })).toMatchObject({
      sourceKey: "custom:teh-rey",
      latitude: null,
    });
    expect(await namesOf(typed.id)).toEqual({ name: "Rey", fa: "ری" });
  });

  it("names a parent by a country code, an ISO code, or a pack's key", async () => {
    const kernel = tree.provinces.get("IR-10")!;
    const packCity = await prisma.division.create({
      data: {
        level: "CITY",
        name: "Isfahan",
        parentId: kernel.id,
        path: `/${tree.asia.id}/${tree.iran.id}/${kernel.id}/`,
        depth: 3,
        sourceKey: "wd:Q42053",
        packKey: "ir",
      },
    });
    const { applied } = await run(
      csv([
        city({ key: "kashan", parent: "IR-10", name: "Kashan", name_fa: "کاشان" }),
        city({
          key: "jolfa",
          parent: "wd:Q42053",
          level: "NEIGHBOURHOOD",
          name: "Jolfa",
          name_fa: "جلفا",
        }),
      ]),
    );
    expect(applied.counts).toMatchObject({ created: 2, failed: 0 });
    expect((await bySource("custom:kashan")).parentId).toBe(kernel.id);
    expect((await bySource("custom:jolfa")).parentId).toBe(packCity.id);
  });
});

describe("an operator's edit in the panel survives a re-import", () => {
  it("leaves a renamed place as the operator named it", async () => {
    await run(csv([province(), city()]));
    const rey = await bySource("custom:teh-rey");
    await updateDivisionForAdmin(rey.id, { name: "Ray" });

    const { preview, applied } = await run(csv([province(), city({ name: "Rey City" })]));
    expect(preview.counts).toMatchObject({ update: 0, skip: 2, error: 0 });
    expect(applied.counts).toMatchObject({ updated: 0, skipped: 2 });
    expect(applied.skips).toEqual([
      { rowNumber: 2, key: DIVISION_SKIP.unchanged, column: "key" },
      { rowNumber: 3, key: DIVISION_SKIP.edited, column: "name" },
    ]);
    expect(preview.samples.skip[1]!.reason).toEqual({ key: DIVISION_SKIP.edited, column: "name" });
    expect((await bySource("custom:teh-rey")).name).toBe("Ray");
  });

  it("leaves a translation the operator changed", async () => {
    await run(csv([province(), city()]));
    const rey = await bySource("custom:teh-rey");
    await translateDivisionForAdmin(rey.id, "fa", "شهرری");
    const { applied } = await run(csv([province(), city({ name_fa: "ری (شهر)" })]));
    expect(applied.counts).toMatchObject({ updated: 0 });
    expect(applied.skips[1]).toEqual({
      rowNumber: 3,
      key: DIVISION_SKIP.edited,
      column: "name_fa",
    });
    expect(await namesOf(rey.id)).toEqual({ name: "Rey", fa: "شهرری" });
  });

  it("does not bring back a place the operator deleted", async () => {
    await run(csv([province(), city()]));
    await deleteDivisionForAdmin((await bySource("custom:teh-rey")).id);
    const { applied } = await run(csv([province(), city()]));
    expect(applied.counts).toMatchObject({ created: 0, skipped: 2, failed: 0 });
    expect(applied.skips[1]).toEqual({ rowNumber: 3, key: DIVISION_SKIP.deleted, column: "key" });
    expect(await prisma.division.findUnique({ where: { sourceKey: "custom:teh-rey" } })).toBeNull();
  });
});

describe("an operator's deletion of a subtree survives a re-import", () => {
  it("skips a place whose parent was deleted with it, in an all-or-nothing run", async () => {
    const rows = [
      province(),
      city(),
      city({
        key: "rey-n",
        parent: "teh-rey",
        level: "NEIGHBOURHOOD",
        name: "Bazaar",
        name_fa: "بازار",
      }),
    ];
    await run(csv(rows));
    await deleteDivisionForAdmin((await bySource("custom:rey-n")).id);
    await deleteDivisionForAdmin((await bySource("custom:teh-rey")).id);
    const { preview, applied } = await run(csv(rows), "all_or_nothing");
    expect(preview.counts).toMatchObject({ error: 0, skip: 3 });
    expect(applied.counts).toMatchObject({ created: 0, skipped: 3, failed: 0 });
    expect(applied.skips.slice(1)).toEqual([
      { rowNumber: 3, key: DIVISION_SKIP.deleted, column: "key" },
      { rowNumber: 4, key: DIVISION_SKIP.deletedWithParent, column: "parent" },
    ]);
  });
});

describe("a row is refused with the column at fault", () => {
  it("an unknown parent", async () => {
    expect(await refusal([city({ parent: "nowhere" })])).toEqual([
      { column: "parent", key: "transfer.import.division.unknown_parent" },
    ]);
  });

  it("a level no deeper than its parent's, by the packs' ranks", async () => {
    expect(
      await refusal([province(), city(), city({ key: "t", parent: "teh-rey", level: "TOWN" })]),
    ).toEqual([{ column: "level", key: "transfer.import.division.level_not_deeper" }]);
    // Deeper need not be the next level down: a neighbourhood straight under a country is a place.
    const { applied } = await run(csv([city({ key: "x", parent: "IR", level: "NEIGHBOURHOOD" })]));
    expect(applied.counts).toMatchObject({ created: 1, failed: 0 });
  });

  it("a key twice in one file, in either mode", async () => {
    for (const mode of ["best_effort", "all_or_nothing"] as const) {
      await resetDatabase();
      tree = await plantIran(["IR-23", "IR-10"]);
      who = await asAdminWithCapability(app, ["settings:manage"]);
      const { preview, applied } = await run(
        csv([province(), city(), city({ name: "Rey again" })]),
        mode,
      );
      expect(preview.samples.error[0]?.errors?.[0]).toMatchObject({
        column: "key",
        key: "transfer.import.division.duplicate_key",
      });
      expect(applied.failures[0]?.errors[0]).toMatchObject({
        column: "key",
        key: "transfer.import.division.duplicate_key",
      });
    }
  });

  it("a place in Iran without a Persian name", async () => {
    expect(await refusal([province(), city({ name_fa: "" })])).toEqual([
      { column: "name_fa", key: "transfer.import.division.name_required_in_locale" },
    ]);
  });

  it("a coordinate out of range", async () => {
    expect(await refusal([province(), city({ latitude: "95", longitude: "-181" })])).toEqual([
      { column: "latitude", key: "transfer.import.division.coordinate_out_of_range" },
      { column: "longitude", key: "transfer.import.division.coordinate_out_of_range" },
    ]);
  });

  it("an ISO code on a place that is not a province, or of another country", async () => {
    expect(await refusal([province(), city({ iso: "IR-99" })])).toEqual([
      { column: "iso", key: "transfer.import.division.iso_invalid" },
    ]);
    expect(await refusal([province({ key: "fr", iso: "FR-75" })])).toEqual([
      { column: "iso", key: "transfer.import.division.iso_invalid" },
    ]);
  });

  it("a key, a level, a name or a parent that is not one", async () => {
    expect(
      await refusal([city({ key: "Rey City", level: "VILLAGE", name: "", parent: "" })]),
    ).toEqual([
      { column: "key", key: "transfer.import.division.key_invalid" },
      { column: "level", key: "transfer.import.division.level_invalid" },
      { column: "name", key: "transfer.import.division.name_required" },
      { column: "parent", key: "transfer.import.division.parent_required" },
    ]);
    expect(await refusal([city({ key: "loop", parent: "loop" })])).toEqual([
      { column: "parent", key: "transfer.import.division.parent_is_self" },
    ]);
    expect(await refusal([province(), city({ name: "x".repeat(201) })])).toEqual([
      { column: "name", key: "transfer.import.division.name_too_long" },
    ]);
  });

  it("a blank key, a pack's key, or an overlong name in another language", async () => {
    expect(await refusal([province(), city({ key: "" })])).toEqual([
      { column: "key", key: "transfer.import.division.key_required" },
    ]);
    expect(await refusal([province(), city({ key: "wd:Q10" })])).toEqual([
      { column: "key", key: "transfer.import.division.key_invalid" },
    ]);
    expect(await refusal([province(), city({ name_fa: "ر".repeat(201) })])).toEqual([
      { column: "name_fa", key: "transfer.import.division.name_too_long" },
    ]);
  });

  it("a change that would leave places under it no deeper than it", async () => {
    await run(
      csv([
        province(),
        city(),
        city({
          key: "rey-n",
          parent: "teh-rey",
          level: "NEIGHBOURHOOD",
          name: "Bazaar",
          name_fa: "بازار",
        }),
      ]),
    );
    expect(await refusal([city({ level: "NEIGHBOURHOOD" })])).toEqual([
      { column: "level", key: "transfer.import.division.level_above_children" },
    ]);
    expect((await bySource("custom:teh-rey")).level).toBe("CITY");
  });

  it("an update onto a name or an ISO code another place has", async () => {
    await run(
      csv([
        province(),
        city(),
        city({ key: "varamin", name: "Varamin", name_fa: "ورامین" }),
        { key: "new-prov", parent: "IR", level: "PROVINCE", name: "New", name_fa: "نو" },
      ]),
    );
    expect(await refusal([city({ key: "varamin", name: "Rey" })])).toEqual([
      { column: "name", key: "transfer.import.division.name_taken" },
    ]);
    expect(
      await refusal([
        {
          key: "new-prov",
          parent: "IR",
          level: "PROVINCE",
          name: "New",
          name_fa: "نو",
          iso: "IR-10",
        },
      ]),
    ).toEqual([{ column: "iso", key: "transfer.import.division.iso_taken" }]);
  });

  it("a name another key already gives a place under the same parent", async () => {
    const kernel = tree.provinces.get("IR-23")!;
    await prisma.division.create({
      data: {
        level: "CITY",
        name: "Rey",
        parentId: kernel.id,
        path: `/${tree.asia.id}/${tree.iran.id}/${kernel.id}/`,
        depth: 3,
        sourceKey: "wd:Q1",
        packKey: "ir",
      },
    });
    expect(await refusal([province(), city()])).toEqual([
      { column: "name", key: "transfer.import.division.name_taken" },
    ]);
  });

  it("has a message for every reason, in English and in Persian", async () => {
    const source = await readFile(
      new URL("../../src/services/import/definitions/divisions.import.ts", import.meta.url),
      "utf8",
    );
    const reasons = [...source.matchAll(/ERR\("[a-z_]+", "([a-z_]+)"/g)].map((m) => m[1]!);
    expect(reasons.length).toBeGreaterThan(10);
    for (const key of Object.values(DIVISION_SKIP)) {
      expect(enDivisionImports[key], key).toBeTruthy();
      expect(faDivisionImports[key], key).toBeTruthy();
    }
    for (const reason of reasons) {
      const key = `transfer.import.division.${reason}`;
      expect(enDivisionImports[key], key).toBeTruthy();
      expect(faDivisionImports[key], key).toBeTruthy();
    }
  });
});

describe("an all-or-nothing apply that would make customers wait", () => {
  /** Upload the sample and preview it, as the panel does. */
  async function previewed() {
    const boundary = "----divisions";
    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${KEY}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="places.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        await readFile(SAMPLE),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    const jobId = created.json().job.id as string;
    const preview = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/preview`,
      headers: { cookie: who.cookie },
    });
    expect(preview.statusCode).toBe(200);
    return { jobId, previewToken: preview.json().previewToken as string };
  }
  const apply = (jobId: string, query: string, payload: Record<string, unknown>) =>
    app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${jobId}/apply${query}`,
      headers: { cookie: who.cookie },
      payload,
    });
  const customPlaces = () =>
    prisma.division.count({ where: { sourceKey: { startsWith: "custom:" } } });

  it("is refused past 2,000 rows with 409, keeps the preview, and runs once acknowledged", async () => {
    const { jobId, previewToken } = await previewed();
    // The refusal reads the row count the preview recorded; a real file of
    // 2,001 places takes 25 s to preview and apply, so the count stands in.
    await prisma.transferJob.update({ where: { id: jobId }, data: { rowCount: 2_001 } });

    const refused = await apply(jobId, "", { previewToken });
    expect(refused.statusCode, refused.body.slice(0, 300)).toBe(409);
    expect(refused.json().error.key).toBe("transfer.import.division.blocking_apply");
    expect(refused.json().error.message).toContain("2001");
    expect(refused.json().error.message).toContain("best-effort");
    expect(await customPlaces()).toBe(0);
    // In the worker too, refused before anything is queued.
    expect((await apply(jobId, "?background=true", { previewToken })).statusCode).toBe(409);
    // Naming all_or_nothing is the same as leaving the mode out.
    expect((await apply(jobId, "", { previewToken, mode: "all_or_nothing" })).statusCode).toBe(409);
    // The preview was not spent: the job still waits for its apply.
    expect(await prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({
      status: "PREVIEWED",
    });

    const acknowledged = await apply(jobId, "?acknowledgeBlocking=true", { previewToken });
    expect(acknowledged.statusCode, acknowledged.body.slice(0, 300)).toBe(200);
    expect(acknowledged.json().counts).toMatchObject({ created: 10, updated: 2, failed: 0 });
    expect(await customPlaces()).toBe(12);
  });

  it("is never refused in best-effort mode, which commits one row at a time", async () => {
    const { jobId, previewToken } = await previewed();
    await prisma.transferJob.update({ where: { id: jobId }, data: { rowCount: 2_001 } });
    const applied = await apply(jobId, "", { previewToken, mode: "best_effort" });
    expect(applied.statusCode, applied.body.slice(0, 300)).toBe(200);
    expect(await customPlaces()).toBe(12);
  });

  it("is not refused at 2,000 rows or below, and only for an importer that declares it", async () => {
    const places = getImporter(KEY)!;
    expect(places.blockingApply?.rows).toBe(2_000);
    expect(() =>
      assertApplyNotBlocking(places, { rowCount: 2_000 }, undefined, false),
    ).not.toThrow();
    expect(() => assertApplyNotBlocking(places, { rowCount: 2_001 }, undefined, false)).toThrow();
    expect(() =>
      assertApplyNotBlocking(places, { rowCount: 2_001 }, undefined, true),
    ).not.toThrow();
    const customers = getImporter("people.customers")!;
    expect(() =>
      assertApplyNotBlocking(customers, { rowCount: 50_000 }, undefined, false),
    ).not.toThrow();
  });

  it("says so in English and in Persian", () => {
    for (const catalogue of [enDivisionImports, faDivisionImports]) {
      const message = catalogue["transfer.import.division.blocking_apply"]!;
      expect(message).toContain("{rows}");
      expect(message).toContain("{limit}");
    }
  });
});

describe("#271, F-567: an import whose server stopped in the middle", () => {
  const post = (url: string, payload?: object) =>
    app.inject({
      method: "POST",
      url,
      headers: { cookie: who.cookie },
      ...(payload ? { payload } : {}),
    });

  async function uploaded(): Promise<string> {
    const boundary = "----divisions";
    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${KEY}`,
      headers: { "content-type": `multipart/form-data; boundary=${boundary}`, cookie: who.cookie },
      payload: Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="places.csv"\r\n` +
            "Content-Type: text/csv\r\n\r\n",
        ),
        await readFile(SAMPLE),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]),
    });
    return created.json().job.id as string;
  }

  /** Left as the claim left it: the worker never ran. The clock moves, not the row. */
  async function endsAfterTheCeiling(jobId: string) {
    const job = () => prisma.transferJob.findUniqueOrThrow({ where: { id: jobId } });
    expect((await job()).status).toBe("RUNNING");
    const at = (ms: number) => new Date(Date.now() + ms);
    expect((await failStuckTransfers(at(TRANSFER_RUNNING_STALE_MS - 60_000))).failed).toBe(0);
    expect((await failStuckTransfers(at(TRANSFER_RUNNING_STALE_MS + 60_000))).failed).toBe(1);
    expect(await job()).toMatchObject({ status: "FAILED", errorKey: "transfer.failed_stalled" });
  }

  it("🔴 claimed by an apply and left, is failed by the sweep after the ceiling", async () => {
    const jobId = await uploaded();
    const { previewToken } = (await post(`/admin/imports/jobs/${jobId}/preview`)).json();
    const applying = await post(`/admin/imports/jobs/${jobId}/apply?background=true`, {
      previewToken,
      mode: "best_effort",
    });
    expect(applying.statusCode, applying.body.slice(0, 300)).toBe(202);
    await endsAfterTheCeiling(jobId);
  });

  it("🔴 claimed by a background preview and left, too", async () => {
    const jobId = await uploaded();
    const previewing = await post(`/admin/imports/jobs/${jobId}/preview?background=true`);
    expect(previewing.statusCode, previewing.body.slice(0, 300)).toBe(202);
    await endsAfterTheCeiling(jobId);
  });
});
