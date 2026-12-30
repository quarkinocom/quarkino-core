import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";
import type { ExportColumn } from "../../src/services/export/types.js";
import { BadRequestError } from "../../src/utils/app-error.js";

/**
 * Dynamic import columns (M57 T57.4a).
 *
 * **The headline is a round trip that used to lose data while reporting
 * success.** An instance defines a profile field, a customer answers it, the
 * export writes the answer — and the import silently dropped it, because an
 * importer's columns were its exporter's STATIC list and a header nobody
 * recognises goes into `extraColumns` rather than into an error. So the first
 * case exports, re-imports, and asserts the stored answer, and the second
 * asserts the column is not reported as extra. Together they are the whole
 * defect.
 *
 * **The second thing to read is that the answers go through the profile
 * surface's own validator.** A profile field carries a type, a configuration, a
 * role audience and sometimes a uniqueness rule. This importer is the third
 * write path into `users.metadata`, and it obeys the same rules as the other
 * two because it calls the same function — not because it re-states them.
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
const { runExport } = await import("../../src/services/export/export.service.js");
const { resolvePermissions } = await import("../../src/services/authz/permission-resolver.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");
const { getImporter, addTestImporters, removeTestImporters } =
  await import("../../src/services/import/registry.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { previewImport } = await import("../../src/services/import/preview.js");
const { applyImport } = await import("../../src/services/import/apply.js");
const { resolveExportScope } = await import("../../src/services/export/gate.js");
const { getExporter } = await import("../../src/services/export/registry.js");
const { resolveImportColumns, resolveImportParams, parseParamsEnvelope, importParamsSchema } =
  await import("../../src/services/import/dynamic-columns.js");
const { enTransfer } = await import("../../src/i18n/messages/en/transfer.js");

let app: FastifyInstance;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
});

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_dyn_role_${process.pid}_${roleSequence}`;
  const role = await prisma.role.create({
    data: {
      key,
      name: key,
      level: 50,
      sortOrder: 500,
      capabilities: { create: capabilities.map((capability) => ({ capability })) },
    },
  });
  const user = await prisma.user.create({
    data: {
      email: `${key}@actors.test`,
      role: "ADMIN",
      emailVerifiedAt: new Date(),
      roleAssignments: { create: { roleId: role.id } },
    },
  });
  await invalidateUser(user.id);
  return {
    cookie: `access_token=${app.jwt.sign({ userId: user.id })}`,
    id: user.id,
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

const fullAccess: Capability[] = ["users:manage", "personal_data:export"];

/** One instance-defined profile question. */
async function profileField(
  key: string,
  overrides: Partial<{ type: string; isUnique: boolean; config: object; label: string }> = {},
) {
  return prisma.profileFieldDefinition.create({
    data: {
      key,
      label: overrides.label ?? key,
      type: overrides.type ?? "text",
      isUnique: overrides.isUnique ?? false,
      isActive: true,
      ...(overrides.config ? { config: overrides.config } : {}),
    },
  });
}

/** Export customers through the real engine and hand back the bytes it wrote. */
async function exportCustomers(who: Awaited<ReturnType<typeof operator>>): Promise<Buffer> {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: { definitionKey: "people.customers", reason: "M57 T57.4a round trip" },
  });
  expect(created.statusCode).toBe(202);
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
  return objects.get(job.objectKey!) ?? Buffer.alloc(0);
}

/** The importer AS A REQUEST WOULD SEE IT — resolved, not the boot-time one. */
async function resolvedCustomers(who: Awaited<ReturnType<typeof operator>>) {
  const importer = getImporter("people.customers")!;
  const exporter = getExporter(importer.exporterKey)!;
  return resolveImportColumns(
    importer,
    {},
    resolveExportScope(exporter, who.actor),
    who.actor.grants,
  );
}

/**
 * A file carrying EVERY column the resolved importer writes, plus the values given.
 *
 * Hand-writing a two-column CSV is refused by `parse-file.ts`, and correctly: a
 * file missing a writable column cannot express "leave this alone", so the
 * parser demands the full header rather than guessing. Building it from the
 * resolved importer also means these fixtures gain a column the day an exporter
 * does, which is the same derivation the feature under test is about.
 */
async function csvFor(
  who: Awaited<ReturnType<typeof operator>>,
  values: Record<string, string>,
): Promise<Buffer> {
  const importer = await resolvedCustomers(who);
  const header = importer.columns.map((column) => column.label);
  const row = importer.columns.map((column) => values[column.key] ?? "");
  return Buffer.from(`${header.join(",")}\r\n${row.join(",")}\r\n`, "utf8");
}

async function importCsv(csv: Buffer, who: Awaited<ReturnType<typeof operator>>) {
  const importer = await resolvedCustomers(who);
  const exporter = getExporter(importer.exporterKey)!;
  const context = { scope: resolveExportScope(exporter, who.actor), now: new Date() };
  const parsed = await parseImportFile(csv, "csv", importer);
  const preview = await previewImport(importer, parsed, context);
  const applied = await applyImport(importer, parsed, context);
  return { parsed, preview, applied };
}

describe("AC1/AC2 — the columns an exporter only has once its data is known", () => {
  it("carries a profile answer out and back in again", async () => {
    const who = await operator(fullAccess);
    await profileField("city", { label: "City" });
    await prisma.user.create({
      data: {
        email: "traveller@example.test",
        role: "CUSTOMER",
        firstName: "Ada",
        metadata: { city: "Bologna" },
      },
    });

    const file = await exportCustomers(who);
    expect(file.toString("utf8")).toContain("Bologna");

    // Wipe the answer, then feed the very bytes the export wrote straight back.
    await prisma.user.update({
      where: { email: "traveller@example.test" },
      data: { metadata: {} },
    });

    const { applied } = await importCsv(file, who);
    expect(applied.counts.failed).toBe(0);

    const restored = await prisma.user.findUniqueOrThrow({
      where: { email: "traveller@example.test" },
      select: { metadata: true },
    });
    expect((restored.metadata as Record<string, unknown>).city).toBe("Bologna");
  });

  it("does not report the dynamic column as one it did not recognise", async () => {
    const who = await operator(fullAccess);
    await profileField("city", { label: "City" });
    await prisma.user.create({
      data: { email: "known@example.test", role: "CUSTOMER", metadata: { city: "Rome" } },
    });

    // The defect's own symptom. `parse-file.ts` files an unrecognised header
    // under `extraColumns` and carries on, so before this task the round trip
    // above reported SUCCESS and dropped the answer. Asserted separately from
    // the stored value because it is the half an operator can see.
    const { parsed } = await importCsv(await exportCustomers(who), who);
    expect(parsed.extraColumns).toEqual([]);
    expect(parsed.header).toContain("profile:city");
  });

  it("leaves an importer whose exporter has no dynamic columns untouched", async () => {
    const who = await operator(["content:manage"]);
    const importer = getImporter("catalog.prices")!;
    const exporter = getExporter(importer.exporterKey)!;
    const resolved = await resolveImportColumns(
      importer,
      {},
      resolveExportScope(exporter, who.actor),
      who.actor.grants,
    );
    // Identity, not equality. `import-prices.test.ts` needed no edit for this
    // task, and that is only guaranteed while the resolver hands the same
    // object back rather than a rebuilt one that happens to match today.
    expect(resolved).toBe(importer);
  });
});

describe("🔒 the answers go through the profile surface's own validator", () => {
  it("refuses a value the field's type rejects, naming the cell", async () => {
    const who = await operator(fullAccess);
    await profileField("joined_on", { type: "date", label: "Joined on" });
    await prisma.user.create({ data: { email: "dated@example.test", role: "CUSTOMER" } });

    const csv = await csvFor(who, {
      email: "dated@example.test",
      "profile:joined_on": "next tuesday",
    });
    const { applied } = await importCsv(csv, who);

    // The DAMAGE before the tally. A count is true of a dozen different faults
    // and names none of them; the stored bag says whether an unparseable date
    // reached the database, which is the thing this guard exists to prevent.
    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: "dated@example.test" },
      select: { metadata: true },
    });
    expect(stored.metadata ?? {}).toEqual({});
    expect(applied.failures[0]?.errors[0]?.column).toBe("profile:joined_on");
    expect(applied.counts.failed).toBe(1);
  });

  it("refuses an answer another customer already holds on a unique field", async () => {
    const who = await operator(fullAccess);
    await profileField("passport", { isUnique: true, label: "Passport" });
    await prisma.user.create({
      data: { email: "holder@example.test", role: "CUSTOMER", metadata: { passport: "AB1234" } },
    });
    await prisma.user.create({ data: { email: "other@example.test", role: "CUSTOMER" } });

    const csv = await csvFor(who, {
      email: "other@example.test",
      "profile:passport": "AB1234",
    });
    const { applied } = await importCsv(csv, who);

    expect(applied.counts.failed).toBe(1);
    expect(applied.failures[0]?.errors[0]).toMatchObject({
      column: "profile:passport",
      key: "transfer.import.customer.profile_not_unique",
    });
    // The message exists in the catalogue, so an operator does not read a key.
    expect(enTransfer["transfer.import.customer.profile_not_unique"]).toBeTruthy();
  });

  it("merges into the bag rather than replacing it", async () => {
    const who = await operator(fullAccess);
    await profileField("city", { label: "City" });
    await prisma.user.create({
      data: {
        email: "keeper@example.test",
        role: "CUSTOMER",
        // `metadata` is a free-form bag that predates the profile fields, and
        // both existing write paths shallow-merge into it. An importer that
        // replaced it would delete this key on every row, silently.
        metadata: { city: "Turin", legacy_note: "keep me" },
      },
    });

    const csv = await csvFor(who, { email: "keeper@example.test", "profile:city": "Milan" });
    const { applied } = await importCsv(csv, who);
    expect(applied.counts.updated).toBe(1);

    const stored = await prisma.user.findUniqueOrThrow({
      where: { email: "keeper@example.test" },
      select: { metadata: true },
    });
    expect(stored.metadata).toEqual({ city: "Milan", legacy_note: "keep me" });
  });

  it("re-importing an unchanged export is a skip, not an update", async () => {
    const who = await operator(fullAccess);
    await profileField("city", { label: "City" });
    await prisma.user.create({
      data: { email: "still@example.test", role: "CUSTOMER", metadata: { city: "Genoa" } },
    });

    const { applied } = await importCsv(await exportCustomers(who), who);
    expect(applied.counts.updated).toBe(0);
    expect(applied.counts.skipped).toBe(1);
  });
});

describe("🔒 AC3 — the parameter channel accepts only what the importer declares", () => {
  const PROBE = "probe.dynamic";

  beforeEach(() => {
    addTestExporters([
      defineExporter({
        key: PROBE,
        label: "Dynamic probe",
        permission: "users.export",
        fileStem: "probe",
        filterSchema: {
          type: "object",
          additionalProperties: false,
          required: ["shape"],
          properties: { shape: { type: "string" }, unrelated: { type: "string" } },
        },
        scope: { model: "User", listPermission: "users.list", ownerNote: "a probe." },
        columns: [
          { key: "handle", label: "Handle", type: "text", source: { model: "User", column: "id" } },
        ],
        dynamicColumns: async (filters) => [
          {
            key: `shaped:${String(filters.shape)}`,
            label: `Shaped ${String(filters.shape)}`,
            type: "text" as const,
            source: { model: "User", column: "metadata" },
          },
        ],
        cursorField: "id",
        count: async () => 0,
        page: async () => ({ rows: [], nextCursor: null }),
      }),
    ]);
    addTestImporters([
      defineImporter(
        {
          key: PROBE,
          label: "Dynamic probe",
          exporterKey: PROBE,
          permission: "users.edit",
          model: "User",
          readOnly: [],
          columnParams: ["shape"],
          match: { columns: ["handle"], find: async () => ({ kind: "none" }) },
          apply: async () => ({ action: "skip", recordId: "x", model: "User" }),
        },
        getExporter(PROBE)!,
      ),
    ]);
  });
  afterEach(() => {
    removeTestImporters([PROBE]);
    removeTestExporters([PROBE]);
  });

  it("publishes the declared parameters, and which are required", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/",
      headers: { cookie: who.cookie },
    });
    const probe = response.json().importers.find((item: { key: string }) => item.key === PROBE) as {
      columnParams: { key: string; required: boolean }[];
    };
    // The exporter declares two filters and the importer declares ONE of them
    // as a column parameter. The catalogue publishes the importer's narrowing,
    // not the exporter's filter list — the panel must ask for what decides the
    // columns and nothing else.
    expect(probe.columnParams).toEqual([
      { key: "shape", label: "shape", labelKey: null, required: true },
    ]);
  });

  it("refuses a parameter the importer does not declare", async () => {
    const importer = getImporter(PROBE)!;
    // Declared by the EXPORTER, and deliberately not by the importer. Trimming
    // it would leave a caller believing it applied.
    expect(() => resolveImportParams(importer, { shape: "a", unrelated: "b" })).toThrow();
    // The KEY, not the rendered sentence: a refusal that says only "bad
    // request" is one an operator cannot act on, and the key names the filter.
    try {
      resolveImportParams(importer, { shape: "a", unrelated: "b" });
      expect.unreachable("an undeclared parameter must be refused");
    } catch (error) {
      expect(error).toMatchObject({ messageKey: "transfer.unknown_filter" });
    }
    expect(() => resolveImportParams(importer, { nowhere: "b" })).toThrow();
  });

  it("refuses a missing required parameter", async () => {
    expect(() => resolveImportParams(getImporter(PROBE)!, {})).toThrow();
    expect(importParamsSchema(getImporter(PROBE)!).required).toEqual(["shape"]);
  });

  it("resolves the column the parameter names, and only that one", async () => {
    const who = await operator(["users:manage"]);
    const importer = getImporter(PROBE)!;
    const exporter = getExporter(PROBE)!;
    const resolved = await resolveImportColumns(
      importer,
      resolveImportParams(importer, { shape: "round" }),
      resolveExportScope(exporter, who.actor),
      who.actor.grants,
    );
    expect(resolved.columns.map((column) => column.key)).toEqual(["handle", "shaped:round"]);
    // Appended AFTER the static ones, always — the leading columns are what a
    // human reads first, and a dynamic set that reordered them would make two
    // files of the same entity look like two different files.
    expect(resolved.columns[0]!.key).toBe("handle");
  });

  it("puts them in the template the operator downloads", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "GET",
      url: `/admin/imports/${PROBE}/template?params=${encodeURIComponent('{"shape":"round"}')}`,
      headers: { cookie: who.cookie },
    });
    expect(response.statusCode).toBe(200);
    const header = response.rawPayload
      .toString("utf8")
      .replace(/^\ufeff/, "")
      .split("\r\n")[0];
    // A template resolved WITHOUT the parameter would be a header its own
    // importer then rejects, which is the one way this route could make things
    // worse than having no template at all.
    expect(header).toBe("Handle,Shaped round");
  });

  it("is a 400 for a template whose required parameter is missing or malformed", async () => {
    const who = await operator(["users:manage"]);
    const missing = await app.inject({
      method: "GET",
      url: `/admin/imports/${PROBE}/template`,
      headers: { cookie: who.cookie },
    });
    expect(missing.statusCode).toBe(400);

    const malformed = await app.inject({
      method: "GET",
      url: `/admin/imports/${PROBE}/template?params=not-json`,
      headers: { cookie: who.cookie },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.message).toBe(enTransfer["transfer.import.params_malformed"]);
  });

  it("reads an envelope, and refuses anything that is not an object", () => {
    expect(parseParamsEnvelope(undefined)).toEqual({});
    expect(parseParamsEnvelope("")).toEqual({});
    expect(parseParamsEnvelope('{"a":1}')).toEqual({ a: 1 });
    // An array parses as JSON and is not a parameter bag. Accepting it would
    // reach `applyFilterSchema` as an object with numeric keys.
    expect(() => parseParamsEnvelope("[1,2]")).toThrow();
    expect(() => parseParamsEnvelope('"a string"')).toThrow();
  });
});

/**
 * A multipart body carrying the file and, before it, the `params` field.
 *
 * The order matters: `@fastify/multipart` exposes the non-file parts on the
 * file part's own `fields`, and only those that arrived first.
 */
function multipart(content: Buffer, params?: string) {
  const boundary = "----m57dynboundary";
  const parts: Buffer[] = [];
  if (params !== undefined) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="params"\r\n\r\n${params}\r\n`,
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="probe.csv"\r\n` +
        "Content-Type: text/csv\r\n\r\n",
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat(parts),
  };
}

describe("🔒 the parameters travel with the JOB, not with each request", () => {
  const PROBE2 = "probe.carried";

  beforeEach(() => {
    addTestExporters([
      defineExporter({
        key: PROBE2,
        label: "Carried probe",
        permission: "users.export",
        fileStem: "carried",
        filterSchema: {
          type: "object",
          additionalProperties: false,
          required: ["shape"],
          properties: { shape: { type: "string" } },
        },
        scope: { model: "User", listPermission: "users.list", ownerNote: "a probe." },
        columns: [
          { key: "handle", label: "Handle", type: "text", source: { model: "User", column: "id" } },
        ],
        dynamicColumns: async (filters) => {
          // A well-typed parameter that names nothing. The entry exporter does
          // exactly this for an unknown `typeKey`, and it is the case that
          // separates "is this key declared" from "does this value resolve".
          if (filters.shape === "unknown") {
            throw new BadRequestError({ messageKey: "transfer.unknown_definition" });
          }
          return [
            {
              key: `shaped:${String(filters.shape)}`,
              label: `Shaped ${String(filters.shape)}`,
              type: "text" as const,
              source: { model: "User", column: "metadata" },
            },
          ];
        },
        cursorField: "id",
        count: async () => 0,
        page: async () => ({ rows: [], nextCursor: null }),
      }),
    ]);
    addTestImporters([
      defineImporter(
        {
          key: PROBE2,
          label: "Carried probe",
          exporterKey: PROBE2,
          permission: "users.edit",
          model: "User",
          readOnly: [],
          columnParams: ["shape"],
          match: { columns: ["handle"], find: async () => ({ kind: "none" }) },
          apply: async () => ({ action: "skip", recordId: "x", model: "User" }),
        },
        getExporter(PROBE2)!,
      ),
    ]);
  });
  afterEach(() => {
    removeTestImporters([PROBE2]);
    removeTestExporters([PROBE2]);
  });

  it("records them on the job and resolves the same columns at preview", async () => {
    const who = await operator(["users:manage"]);
    const file = Buffer.from("Handle,Shaped round\r\nh1,value\r\n", "utf8");
    const body = multipart(file, JSON.stringify({ shape: "round" }));

    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${PROBE2}`,
      headers: { ...body.headers, cookie: who.cookie },
      payload: body.payload,
    });
    expect(created.statusCode).toBe(201);

    // Recorded, not re-supplied. A request that could send them again would let
    // an apply run against a column set the preview never saw — the one thing
    // the preview token exists to make impossible.
    const job = await prisma.transferJob.findUniqueOrThrow({
      where: { id: created.json().job.id },
    });
    expect(job.filters).toEqual({ shape: "round" });

    const preview = await app.inject({
      method: "POST",
      url: `/admin/imports/jobs/${job.id}/preview`,
      headers: { cookie: who.cookie },
    });
    // A preview that resolved the DEFAULT column set would refuse this file:
    // its header names a column that only exists once `shape` is known.
    expect(preview.statusCode).toBe(200);
    expect(preview.json().summary.counts).toMatchObject({ skip: 1, error: 0 });
  });

  it("is a 400 with NO JOB ROW when a parameter names nothing", async () => {
    const who = await operator(["users:manage"]);
    const before = await prisma.transferJob.count();
    const body = multipart(
      Buffer.from("Handle\r\nh1\r\n", "utf8"),
      JSON.stringify({ shape: "unknown" }),
    );

    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${PROBE2}`,
      headers: { ...body.headers, cookie: who.cookie },
      payload: body.payload,
    });
    // The columns are resolved while CREATING the job, so a value that resolves
    // to nothing is an answer the operator can act on rather than a job that
    // goes FAILED half a minute later with the same information.
    expect(created.statusCode).toBe(400);
    expect(await prisma.transferJob.count()).toBe(before);
  });

  it("is a 400 with NO JOB ROW when a required parameter is missing", async () => {
    const who = await operator(["users:manage"]);
    const before = await prisma.transferJob.count();
    const body = multipart(Buffer.from("Handle\r\nh1\r\n", "utf8"));

    const created = await app.inject({
      method: "POST",
      url: `/admin/imports/${PROBE2}`,
      headers: { ...body.headers, cookie: who.cookie },
      payload: body.payload,
    });
    expect(created.statusCode).toBe(400);
    // Nothing written anywhere — the same promise the upload gate already makes
    // for a file it refuses, extended to a request it cannot resolve columns for.
    expect(await prisma.transferJob.count()).toBe(before);
  });
});

describe("🔒 AC4/AC5 — a column that arrives late is held to the same rules", () => {
  const SOURCELESS = "probe.sourceless";

  beforeEach(() => {
    addTestExporters([
      defineExporter({
        key: SOURCELESS,
        label: "Sourceless probe",
        permission: "users.export",
        fileStem: "sourceless",
        filterSchema: { type: "object", additionalProperties: false, properties: {} },
        scope: { model: "User", listPermission: "users.list", ownerNote: "a probe." },
        columns: [
          { key: "handle", label: "Handle", type: "text", source: { model: "User", column: "id" } },
        ],
        // No `source`. On the EXPORT side this is what `personal-data.ts` is
        // asked about, so a column without one is a column the personal gate
        // cannot classify — and until this task the import side never ran the
        // check at all.
        dynamicColumns: async () =>
          [{ key: "secret", label: "Secret", type: "text" }] as unknown as ExportColumn[],
        cursorField: "id",
        count: async () => 0,
        page: async () => ({ rows: [], nextCursor: null }),
      }),
    ]);
    addTestImporters([
      defineImporter(
        {
          key: SOURCELESS,
          label: "Sourceless probe",
          exporterKey: SOURCELESS,
          permission: "users.edit",
          model: "User",
          readOnly: [],
          match: { columns: ["handle"], find: async () => ({ kind: "none" }) },
          apply: async () => ({ action: "skip", recordId: "x", model: "User" }),
        },
        getExporter(SOURCELESS)!,
      ),
    ]);
  });
  afterEach(() => {
    removeTestImporters([SOURCELESS]);
    removeTestExporters([SOURCELESS]);
  });

  it("refuses a dynamic column with no source, naming it", async () => {
    const who = await operator(["users:manage"]);
    const importer = getImporter(SOURCELESS)!;
    const exporter = getExporter(SOURCELESS)!;
    await expect(
      resolveImportColumns(importer, {}, resolveExportScope(exporter, who.actor), who.actor.grants),
    ).rejects.toThrow(/secret/);
  });

  it("refuses it on the template route too, rather than serving the column", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "GET",
      url: `/admin/imports/${SOURCELESS}/template`,
      headers: { cookie: who.cookie },
    });
    // A definition's own mistake, so a 500 rather than a 400: telling the
    // operator "your request was bad" would send them looking at a parameter
    // they got right.
    expect(response.statusCode).toBe(500);
  });
});

describe("🔒 the boot guard sees a parameter the exporter never declared", () => {
  it("refuses to define an importer naming an undeclared filter", () => {
    addTestExporters([
      defineExporter({
        key: "probe.boot",
        label: "Boot probe",
        permission: "users.export",
        fileStem: "boot",
        filterSchema: { type: "object", additionalProperties: false, properties: {} },
        scope: { model: "User", listPermission: "users.list", ownerNote: "a probe." },
        columns: [
          { key: "handle", label: "Handle", type: "text", source: { model: "User", column: "id" } },
        ],
        cursorField: "id",
        count: async () => 0,
        page: async () => ({ rows: [], nextCursor: null }),
      }),
    ]);
    try {
      expect(() =>
        defineImporter(
          {
            key: "probe.boot",
            label: "Boot probe",
            exporterKey: "probe.boot",
            permission: "users.edit",
            model: "User",
            readOnly: [],
            columnParams: ["typeKey"],
            match: { columns: ["handle"], find: async () => ({ kind: "none" }) },
            apply: async () => ({ action: "skip", recordId: "x", model: "User" }),
          },
          getExporter("probe.boot")!,
        ),
      ).toThrow(/typeKey/);
    } finally {
      removeTestExporters(["probe.boot"]);
    }
  });
});
