import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * JSON and JSONL, end to end (M57 T57.6, #377).
 *
 * `src/lib/spreadsheet/json.test.ts` asserts what the writers and the reader do
 * with one value. This file asserts the things that only exist once the format
 * is wired through: that the engine writes it, that the import half reads it
 * back through the SAME header rules a CSV goes through, that the upload gate
 * accepts `.jsonl` and refuses `.json`, and that a client which never asked for
 * any of this is unaffected.
 *
 * ## The round trip is the case to read first
 *
 * Export as JSONL, feed the bytes straight back into `parseImportFile`, and the
 * `007` that a spreadsheet would have turned into `7` comes back as `007`. That
 * is the whole claim of the feature, and every other case here is a way it
 * could be true in a file and false in the system.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { addTestExporters, removeTestExporters, exporterCatalog } =
  await import("../../src/services/export/registry.js");
const { addTestImporters, removeTestImporters } =
  await import("../../src/services/import/registry.js");
const { buildExportFile } = await import("../../src/services/export/build-file.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { EXPORT_FORMATS } = await import("../../src/services/export/types.js");
const { assertExportFormat } = await import("../../src/services/export/export.service.js");
const { systemPolicies, POLICY_KEY } = await import("../../src/services/media/policy-defaults.js");
const { resolvePolicy } = await import("../../src/services/media/upload-policy.js");
const { enforcePolicy } = await import("../../src/services/media/policy-enforcement.js");

let app: FastifyInstance;
let directory: string;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  directory = await mkdtemp(join(tmpdir(), "m57-formats-"));
});
afterAll(async () => {
  await app.close();
  await rm(directory, { recursive: true, force: true });
});
beforeEach(async () => resetDatabase());

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_fmt_role_${process.pid}_${roleSequence}`;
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
  return { cookie: `access_token=${app.jwt.sign({ userId: user.id })}`, id: user.id };
}

/**
 * A definition pair that exists only here.
 *
 * Its `reference` column is TEXT holding digits and its `code` column is text
 * holding a 16-digit identifier — the two values a spreadsheet destroys — and
 * its importer matches on `reference`, so a round trip has to preserve them or
 * every row creates a duplicate instead of updating one.
 */
const KEY = "m57.formats_probe";

/**
 * Every column names a SOURCE rather than being computed.
 *
 * A computed column has nothing to write back to, and `define.ts` refuses an
 * importer that does not mark one read-only — so a probe of computed columns
 * would have no writable column at all and could not exercise the round trip
 * this file exists for. `User.id` stands in for a stored home in each case;
 * nothing here reads a row.
 */
const SOURCE = { model: "User", column: "id" } as const;

const COLUMNS = [
  { key: "reference", label: "Reference", type: "text" as const, source: SOURCE },
  { key: "code", label: "Code", type: "text" as const, source: SOURCE },
  {
    key: "amountMinor",
    label: "Amount",
    type: "money" as const,
    // AC3: a money column names the column that says which currency it is in,
    // and `define.ts` refuses one that does not — so the pairing is a boot
    // guard rather than a convention.
    currencyKey: "currency",
    source: SOURCE,
  },
  { key: "currency", label: "Currency", type: "text" as const, source: SOURCE },
  { key: "quantity", label: "Quantity", type: "integer" as const, source: SOURCE },
  { key: "enabled", label: "Enabled", type: "boolean" as const, source: SOURCE },
  { key: "note", label: "Note", type: "text" as const, source: SOURCE },
];

const ROWS = [
  {
    reference: "007",
    code: "9007199254740993",
    amountMinor: 1250,
    currency: "EUR",
    quantity: 999999777555335,
    enabled: true,
    note: null,
  },
  {
    reference: "1-2",
    code: "0000000000000001",
    amountMinor: -500,
    currency: "EUR",
    quantity: 0,
    enabled: false,
    note: "a, comma",
  },
];

const PROBE_EXPORTER = defineExporter({
  key: KEY,
  label: "Formats probe",
  permission: "users.export",
  fileStem: "probe",
  filterSchema: { type: "object", additionalProperties: false, properties: {} },
  scope: {
    model: "User",
    listPermission: "users.list",
    ownerNote: "a synthetic row has no operator owner.",
  },
  columns: COLUMNS,
  cursorField: "reference",
  count: async () => ROWS.length,
  page: async (_context, after) => ({
    rows: after === null ? ROWS : [],
    nextCursor: null,
  }),
});

// Registered at module load, BEFORE `defineImporter` runs: an importer derives
// its columns from its exporter and resolves the name at boot, so registering
// the pair from a `beforeAll` would refuse the importer before the first test.
addTestExporters([PROBE_EXPORTER]);

const PROBE_IMPORTER = defineImporter(
  {
    key: KEY,
    label: "Formats probe",
    exporterKey: KEY,
    permission: "users.edit",
    model: "User",
    readOnly: ["reference"],
    match: { columns: ["reference"], find: async () => ({ kind: "none" }) },
    apply: async () => ({ action: "skip", recordId: "x", model: "User" }),
  },
  PROBE_EXPORTER,
);

addTestImporters([PROBE_IMPORTER]);
afterAll(() => {
  removeTestImporters([KEY]);
  removeTestExporters([KEY]);
});

let fileSequence = 0;

/** Run the real engine and hand back the bytes it wrote. */
async function exportBytes(format: "csv" | "xlsx" | "jsonl" | "json"): Promise<Buffer> {
  fileSequence += 1;
  const path = join(directory, `probe-${fileSequence}.${format}`);
  await buildExportFile({
    definition: PROBE_EXPORTER,
    format,
    context: {
      filters: {},
      scope: {
        scope: "all",
        orgScope: "all_orgs",
        where: {},
        organizationId: "org_root",
        actorId: "test",
      },
      columns: COLUMNS,
      batchSize: 100,
      now: new Date(0),
    },
    destinationPath: path,
    totalRows: ROWS.length,
  });
  return readFile(path);
}

describe("the round trip that the format exists for", () => {
  it("carries 007 and a 16-digit code back out of a JSONL export (AC2, AC4, AC11)", async () => {
    const parsed = await parseImportFile(await exportBytes("jsonl"), "jsonl", PROBE_IMPORTER);

    expect(parsed.rows).toHaveLength(ROWS.length);
    // `raw` is the file's own text before typing, which is what a re-upload
    // and a failure report both carry.
    expect(parsed.rows[0]!.raw[0]).toBe("007");
    expect(parsed.rows[0]!.raw[1]).toBe("9007199254740993");
    expect(parsed.rows[1]!.raw[0]).toBe("1-2");
    // A leading-zero identifier, which is the same hazard one column over.
    expect(parsed.rows[1]!.raw[1]).toBe("0000000000000001");
  });

  it("maps the file by column KEY and reports nothing extra or missing (AC11)", async () => {
    const parsed = await parseImportFile(await exportBytes("jsonl"), "jsonl", PROBE_IMPORTER);

    // A JSONL file is keyed by the exporter's KEYS, and `mapHeader` matches on
    // key before label — so the file the export produced is one the import half
    // accepts whole. An unrecognised key here would be silently filed under
    // `extraColumns` and every value in that column would vanish.
    expect(parsed.extraColumns).toEqual([]);
    expect(parsed.missingOptional).toEqual([]);
    expect(parsed.header).toEqual(COLUMNS.map((column) => column.key));
  });

  it("types every cell the same way a CSV of the same rows does (AC1, AC11)", async () => {
    const fromJsonl = await parseImportFile(await exportBytes("jsonl"), "jsonl", PROBE_IMPORTER);
    const fromCsv = await parseImportFile(await exportBytes("csv"), "csv", PROBE_IMPORTER);

    // The COERCED values, not the raw text: the two formats spell a boolean and
    // a number differently and must land on the same typed value. This is the
    // assertion that would fail if the JSONL path had its own coercion.
    expect(fromJsonl.rows.map((row) => row.outcome)).toEqual(
      fromCsv.rows.map((row) => row.outcome),
    );
  });

  it("reports a JSONL row by its own file line, so an error can be found", async () => {
    const parsed = await parseImportFile(await exportBytes("jsonl"), "jsonl", PROBE_IMPORTER);
    // A JSONL file has no header line: its first record IS line 1. Numbering
    // from 2, as a CSV does, would send an operator one line wrong every time.
    expect(parsed.rows.map((row) => row.rowNumber)).toEqual([1, 2]);
  });

  it("gives a JSON array export the same objects as the JSONL of the same rows", async () => {
    const array = JSON.parse((await exportBytes("json")).toString("utf8")) as unknown[];
    const lines = (await exportBytes("jsonl"))
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
    expect(array).toEqual(lines);
    // The currency travels beside the minor units (AC3): an integer with no
    // currency is a number nobody can spend.
    expect(array[0]).toMatchObject({
      reference: "007",
      amountMinor: 1250,
      currency: "EUR",
      enabled: true,
    });
  });
});

describe("🔒 the upload gate, which decides what may come back in", () => {
  function importPolicy() {
    const spec = systemPolicies().find((policy) => policy.key === POLICY_KEY.ImportFile)!;
    return resolvePolicy(spec as never);
  }

  it.each(["application/x-ndjson", "application/json", "text/plain"])(
    "accepts a .jsonl file declared as %s",
    async (declaredMime) => {
      // Three, because a browser guesses. `application/x-ndjson` is what a
      // reader that knows the format sends, `application/json` is the common
      // wrong guess, and `text/plain` is what most browsers actually send for
      // an extension they do not recognise. The EXTENSION is what decides —
      // the same pairing that makes `text/plain` safe for a CSV.
      expect(
        enforcePolicy(importPolicy(), {
          bytes: await exportBytes("jsonl"),
          declaredMime,
          originalName: "probe.jsonl",
        }).kind,
      ).toBe("RAW");
    },
  );

  it("refuses JSONL BYTES under a .txt name — the extension is the gate", async () => {
    // The MIME list alone would let this through, which is why the policy
    // pairs it with an extension list rather than trusting either one.
    await expect(async () =>
      enforcePolicy(importPolicy(), {
        bytes: await exportBytes("jsonl"),
        declaredMime: "text/plain",
        originalName: "probe.txt",
      }),
    ).rejects.toThrow();
  });

  it("refuses a .json file — D57.6, and the reason is the memory ceiling", async () => {
    // A JSON array has to be held whole to be parsed, which would put back the
    // ceiling the whole engine exists to remove. So the array is an EXPORT
    // format only, and the refusal is at the extension rather than three layers
    // in where it would have already been read.
    await expect(async () =>
      enforcePolicy(importPolicy(), {
        bytes: await exportBytes("json"),
        declaredMime: "application/json",
        originalName: "probe.json",
      }),
    ).rejects.toThrow();
  });
});

describe("AC16 — the contract carries the new values", () => {
  it("offers all four formats in the exporter catalogue", async () => {
    const item = exporterCatalog(
      { grants: ["users.export", "users.list"], organizationId: "org_root" },
      "en",
    ).find((one) => one.key === KEY);
    expect(item?.formats).toEqual(["csv", "xlsx", "jsonl", "json"]);
  });

  it("publishes the same four through the endpoint an operator reads", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
    });
    expect(response.statusCode).toBe(200);
    const listed = response.json().exporters as { key: string; formats: string[] }[];
    expect(listed.length).toBeGreaterThan(0);
    for (const one of listed) expect(one.formats).toEqual([...EXPORT_FORMATS]);
  });

  it("derives the accepted set from EXPORT_FORMATS rather than a second list", () => {
    // The failure this prevents: a format added to the enum and not to the
    // validator, which reads as "the API says it supports this" and answers 400.
    for (const format of EXPORT_FORMATS) expect(assertExportFormat(format)).toBe(format);
    expect(() => assertExportFormat("yaml")).toThrow();
  });

  it("names all four at each SURFACE of the generated OpenAPI document", async () => {
    /**
     * ⚠️ Read from the GENERATED spec at each enum's own PATH, not by searching
     * the whole document for a string.
     *
     * The first version of this case did the latter — `toContain('"csv",…')` —
     * and it had a hole exactly where the risk is. `"csv","xlsx","jsonl","json"`
     * appears twice: once in the catalogue's `formats` RESPONSE enum, which is
     * the breaking change this MR is labelled for, and once in the create
     * body's `format` REQUEST enum, which is additive. A merge that kept the
     * request half and lost the response half would still have satisfied it —
     * and the change would silently have become non-breaking while the MR kept
     * its `breaking-change` label. A label that is wrong in the direction that
     * looks safe is the worst way for a label to be wrong.
     *
     * `export.schemas.ts` is a file two lanes edit this round, so this is not
     * hypothetical: a conflict resolution is precisely where one region of a
     * file is dropped while the rest survives.
     */
    const spec = JSON.parse(await readFile("docs/endpoints/openapi.json", "utf8")) as Record<
      string,
      never
    >;
    const at = (path: string): unknown =>
      path
        .split(".")
        .reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], spec);

    // 🔴 The RESPONSE enum — the breaking half.
    expect(
      at(
        "paths./admin/exports/.get.responses.200.content.application/json.schema" +
          ".properties.exporters.items.properties.formats.items.enum",
      ),
      "the exporter catalogue's `formats` RESPONSE enum",
    ).toEqual([...EXPORT_FORMATS]);

    // 🔴 The job's own format, on all three surfaces that carry a job.
    for (const [path, where] of [
      [
        "paths./admin/exports/.post.responses.202.content.application/json.schema" +
          ".properties.job.properties.format.enum",
        "POST /admin/exports/",
      ],
      [
        "paths./admin/exports/jobs.get.responses.200.content.application/json.schema" +
          ".properties.jobs.items.properties.format.enum",
        "GET /admin/exports/jobs",
      ],
      [
        "paths./admin/exports/jobs/{id}.get.responses.200.content.application/json.schema" +
          ".properties.job.properties.format.enum",
        "GET /admin/exports/jobs/{id}",
      ],
    ] as const) {
      expect(at(path), `the job \`format\` RESPONSE enum on ${where}`).toEqual(
        EXPORT_FORMATS.map((format) => format.toUpperCase()),
      );
    }

    // The REQUEST enum, additive — asserted separately so losing one half
    // cannot be covered by the other.
    expect(
      at(
        "paths./admin/exports/.post.requestBody.content.application/json.schema" +
          ".properties.format.enum",
      ),
      "the create body's `format` REQUEST enum",
    ).toEqual([...EXPORT_FORMATS]);
  });
});

describe("AC17 — a client that never asked for any of this is unaffected", () => {
  it("still defaults to CSV when no format is supplied", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie: who.cookie },
      payload: { definitionKey: KEY },
    });
    expect(response.statusCode).toBe(202);
    expect(response.json().job.format).toBe("CSV");
  });

  it("still produces byte-identical CSV for the same rows", async () => {
    // The widening touched the writer factory's signature and `build-file.ts`'s
    // call to it. Neither may change what a CSV export contains, and "the CSV
    // tests still pass" is a weaker statement than this one.
    const first = await exportBytes("csv");
    const second = await exportBytes("csv");
    expect(first.equals(second)).toBe(true);
    expect(first.toString("utf8")).toContain(
      "Reference,Code,Amount,Currency,Quantity,Enabled,Note",
    );
  });
});
