import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * Import templates (M57 T57.2, #373).
 *
 * **The load-bearing case is the round trip, not the header comparison.** A
 * template whose headers happen to match the definition proves nothing an
 * assertion over two arrays would not; a template that its own importer PARSES,
 * with no extra column and no missing one, proves the file is usable. That is
 * the case to read first.
 *
 * **The second is AC6, and it is why this feature is worth having.** A template
 * for an importer that exists only inside this test is served correctly with no
 * code written for it. If that ever stops being true, somebody has written a
 * per-importer template and the generator has become a lookup table.
 */
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { invalidateUser } = await import("../../src/services/authz/capability-resolver.js");
const { getImporter, allImporters, addTestImporters, removeTestImporters } =
  await import("../../src/services/import/registry.js");
const { addTestExporters, removeTestExporters } =
  await import("../../src/services/export/registry.js");
const { defineImporter } = await import("../../src/services/import/define.js");
const { defineExporter } = await import("../../src/services/export/define.js");
const { parseImportFile } = await import("../../src/services/import/parse-file.js");
const { buildImportTemplate, templateFileName, exampleCell } =
  await import("../../src/services/import/template.js");

let app: FastifyInstance;
let roleSequence = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => resetDatabase());

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m57_tmpl_role_${process.pid}_${roleSequence}`;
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

describe("AC1 — the header IS the definition, for every registered importer", () => {
  it("matches each importer's own labels rather than a literal", async () => {
    // In a loop over the live registry, so registering a new importer without a
    // usable template fails here rather than on the day somebody downloads one.
    expect(allImporters().length).toBeGreaterThanOrEqual(2);

    for (const importer of allImporters()) {
      const csv = (await buildImportTemplate(importer, "csv")).toString("utf8");
      const [header] = csv.replace(/^\ufeff/, "").split("\r\n");
      const expected = importer.columns.map((column) => column.label);
      expect(header, `template header for ${importer.key}`).toBe(expected.join(","));
    }
  });
});

describe("AC2 — a template its own importer parses", () => {
  /**
   * ⚠️ This case does NOT distinguish a label header from a key header, and
   * that is worth knowing rather than discovering.
   *
   * `parse-file.ts` matches a header on the column KEY first and its LABEL
   * second, so a template written with keys parses just as cleanly. Sabotaging
   * `templateHeader` to write keys failed AC1 and the two cases below it, and
   * left this one green — so AC1 is the case that pins the header, and this one
   * pins that the file is USABLE. Both are load-bearing and neither subsumes
   * the other; do not let a later simplification keep only this one.
   */
  it("round-trips with no extra column and no missing one", async () => {
    for (const importer of allImporters()) {
      const bytes = await buildImportTemplate(importer, "csv");
      const parsed = await parseImportFile(bytes, "csv", importer);

      expect(parsed.extraColumns, `extra columns for ${importer.key}`).toEqual([]);
      expect(parsed.missingOptional, `missing columns for ${importer.key}`).toEqual([]);
      // One example row, and every cell in it typed rather than refused.
      expect(parsed.rows).toHaveLength(1);
      expect(parsed.rows[0]!.outcome.ok, `example row for ${importer.key}`).toBe(true);
    }
  });
});

describe("AC3-AC5 — the example row shows the shape a cell must take", () => {
  it("writes money as integer minor units, never a formatted decimal", () => {
    expect(exampleCell({ key: "a", label: "A", type: "money", readOnly: false })).toBe(1250);
    // The point of the number: 1250 reads as 12.50 in a two-decimal currency
    // and as 1250 in one with none, so it cannot be mistaken for a decimal.
    expect(
      Number.isInteger(exampleCell({ key: "a", label: "A", type: "money", readOnly: false })),
    ).toBe(true);
  });

  it("writes a date in the one form the coercer accepts without guessing", () => {
    expect(exampleCell({ key: "d", label: "D", type: "date", readOnly: false })).toBe("2026-01-01");
  });

  it("includes the read-only columns, because the match columns are among them", async () => {
    const prices = getImporter("catalog.prices")!;
    const csv = (await buildImportTemplate(prices, "csv")).toString("utf8");
    const [header] = csv.replace(/^\ufeff/, "").split("\r\n");
    for (const key of prices.match.columns) {
      const column = prices.columns.find((candidate) => candidate.key === key)!;
      expect(header, `match column ${key} must be in the template`).toContain(column.label);
    }
  });
});

describe("AC6 — a template is GENERATED, proven by an importer that exists only here", () => {
  const EXPORTER_KEY = "m57.template_probe";

  beforeEach(() => {
    const exporter = defineExporter({
      key: EXPORTER_KEY,
      label: "Template probe",
      permission: "users.export",
      fileStem: "probe",
      scope: {
        model: "User",
        listPermission: "users.list",
        ownerNote: "a probe definition that never reads a row.",
      },
      filterSchema: { type: "object", additionalProperties: false, properties: {} },
      columns: [
        { key: "handle", label: "Handle", type: "text", source: { model: "User", column: "id" } },
        {
          key: "counted",
          label: "Counted",
          type: "integer",
          source: { model: "User", column: "id" },
        },
        {
          key: "when",
          label: "When",
          type: "date",
          source: { model: "User", column: "createdAt" },
        },
      ],
      cursorField: "id",
      count: async () => 0,
      page: async () => ({ rows: [], nextCursor: null }),
    });
    addTestExporters([exporter]);
    addTestImporters([
      defineImporter(
        {
          key: EXPORTER_KEY,
          label: "Template probe",
          exporterKey: EXPORTER_KEY,
          permission: "users.edit",
          model: "User",
          readOnly: ["handle"],
          match: { columns: ["handle"], find: async () => ({ kind: "none" }) },
          apply: async () => ({ action: "skip", recordId: "x", model: "User" }),
        },
        exporter,
      ),
    ]);
  });

  afterEach(() => {
    removeTestImporters([EXPORTER_KEY]);
    removeTestExporters([EXPORTER_KEY]);
  });

  it("serves a correct template for a definition no code here knows about", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "GET",
      url: `/admin/imports/${EXPORTER_KEY}/template`,
      headers: { cookie: who.cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.rawPayload.toString("utf8").replace(/^\ufeff/, "");
    const [header, example] = body.split("\r\n");
    expect(header).toBe("Handle,Counted,When");
    // One cell per declared type, and nothing per key: the probe's columns were
    // invented in this file and the generator has never seen them.
    expect(example).toBe("example,1,2026-01-01");
  });

  it("serves it as an attachment named after the exporter", async () => {
    const who = await operator(["users:manage"]);
    const response = await app.inject({
      method: "GET",
      url: `/admin/imports/${EXPORTER_KEY}/template?format=csv`,
      headers: { cookie: who.cookie },
    });
    expect(response.headers["content-disposition"]).toBe(
      'attachment; filename="template_probe-template.csv"',
    );
    expect(response.headers["content-type"]).toBe("text/csv; charset=utf-8");
    expect(response.headers["cache-control"]).toBe("private, no-store");
  });
});

describe("the xlsx half", () => {
  it("writes a real workbook, not a CSV with another extension", async () => {
    const prices = getImporter("catalog.prices")!;
    const bytes = await buildImportTemplate(prices, "xlsx");
    // A ZIP local-file header. The writers are shared with the export path, so
    // this is a check that the format argument reached the right one rather
    // than a test of the writer itself.
    expect(bytes.subarray(0, 2).toString("latin1")).toBe("PK");
    expect(templateFileName(prices, "xlsx")).toBe("prices-template.xlsx");

    const parsed = await parseImportFile(bytes, "xlsx", prices);
    expect(parsed.extraColumns).toEqual([]);
    expect(parsed.rows).toHaveLength(1);
  });
});

describe("🔒 AC7-AC9 — who may fetch one, and what a refusal says", () => {
  it("is 404 for an importer this operator may not run, never 403", async () => {
    // The catalogue answers by OMISSION, so this route must too — a 403 here
    // beside an absence there would confirm exactly what was kept from them.
    // A capability with no power over the catalogue at all. It has to be one
    // the PRICES importer's `content_types.edit` is not reachable from, which
    // rules out `content:manage` — the same capability the test below uses to
    // prove the positive case.
    const reader = await operator(["media:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/catalog.prices/template",
      headers: { cookie: reader.cookie },
    });
    expect(response.statusCode).toBe(404);

    // The SAME answer as a key that never existed — asserted as a comparison
    // between the two responses, so a later change that adds a reason to one of
    // them fails here.
    const unknown = await app.inject({
      method: "GET",
      url: "/admin/imports/does.not.exist/template",
      headers: { cookie: reader.cookie },
    });
    expect(unknown.statusCode).toBe(response.statusCode);
    expect(unknown.json().error.code).toBe(response.json().error.code);
  });

  it("serves it to an operator who may run that importer", async () => {
    const writer = await operator(["content:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/catalog.prices/template",
      headers: { cookie: writer.cookie },
    });
    expect(response.statusCode).toBe(200);
  });

  it("is 401 for a guest", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/catalog.prices/template",
    });
    expect(response.statusCode).toBe(401);
  });

  it("serves a JSONL template, which T57.6 added to the enum", async () => {
    const writer = await operator(["content:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/catalog.prices/template?format=jsonl",
      headers: { cookie: writer.cookie },
    });
    // This case used to assert 400, with a note that widening the enum should
    // change it rather than let it silently start serving something. T57.6
    // widened it, so here is the changed case: one object, keyed by the
    // importer's own column KEYS.
    expect(response.statusCode).toBe(200);
    const lines = response.rawPayload.toString("utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    const example = JSON.parse(lines[0]!) as Record<string, unknown>;
    const prices = getImporter("catalog.prices")!;
    expect(Object.keys(example)).toEqual(prices.columns.map((column) => column.key));
  });

  it("refuses format=json, which D57.6 deliberately leaves out", async () => {
    const writer = await operator(["content:manage"]);
    const response = await app.inject({
      method: "GET",
      url: "/admin/imports/catalog.prices/template?format=json",
      headers: { cookie: writer.cookie },
    });
    // Refused by the querystring schema before the handler runs. A JSON array
    // has to be held whole to be parsed, so the import half reads JSONL only,
    // and a template in a format that cannot be uploaded back is worth nobody's
    // while to produce. The route's own description says so.
    expect(response.statusCode).toBe(400);
    expect(response.json().error.details.fields).toHaveProperty("format");
  });
});
