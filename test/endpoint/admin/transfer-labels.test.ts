import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The export and import catalogues in the reader's language (#20 D14, D-012 G).
 *
 * The panel's words follow the request; the FILE's do not. A column's label is
 * the header an import matches on, so a template asked for in Persian still
 * carries the English header, and `key` is what joins the two.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma } = await import("../../../src/database/prisma.js");
const { resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app)).cookie;
});

const PERSIAN = /[\u0600-\u06FF]/;
const get = (url: string, locale: string) =>
  app.inject({ method: "GET", url, headers: { cookie, "accept-language": locale } });

interface Column {
  key: string;
  label: string;
  labelKey: string | null;
}
interface Item {
  key: string;
  label: string;
  labelKey: string | null;
  description?: string;
  descriptionKey?: string | null;
  columns: Column[];
  filterSchema?: {
    required?: string[];
    properties: Record<string, { label: string; labelKey: string | null; description?: string }>;
  };
  columnParams?: { key: string; label: string; labelKey: string | null; required: boolean }[];
}

describe("GET /admin/exports/ — the exporters in the reader's language", () => {
  it("🔴 L1 — names, descriptions and columns are Persian in fa and English in en, with their keys", async () => {
    const fa = await get("/admin/exports/", "fa");
    expect(fa.statusCode).toBe(200);
    const redirects: Item = fa.json().exporters.find((e: Item) => e.key === "seo.redirects");
    expect(redirects).toMatchObject({
      label: "تغییرمسیرها",
      labelKey: "content_transfer.export.seo_redirects.label",
      descriptionKey: "content_transfer.export.seo_redirects.description",
    });
    expect(redirects.description).toMatch(PERSIAN);
    expect(redirects.columns.find((c) => c.key === "sourcePath")).toEqual(
      expect.objectContaining({
        label: "مسیر مبدأ",
        labelKey: "content_transfer.field.source_path",
      }),
    );
    for (const exporter of fa.json().exporters as Item[]) {
      expect(exporter.label, exporter.key).toMatch(PERSIAN);
      for (const column of exporter.columns) expect(column.label, column.key).toMatch(PERSIAN);
    }

    const en = await get("/admin/exports/", "en");
    const enRedirects: Item = en.json().exporters.find((e: Item) => e.key === "seo.redirects");
    expect(enRedirects.label).toBe("Redirects");
    expect(enRedirects.columns.find((c) => c.key === "sourcePath")!.label).toBe("Source path");
  });

  it("🔴 L2 — every filter is Persian in fa and English in en, with its key, and is still checked as declared", async () => {
    const read = async (locale: string) => {
      const exporters: Item[] = (await get("/admin/exports/", locale)).json().exporters;
      return new Map(exporters.map((exporter) => [exporter.key, exporter.filterSchema!]));
    };
    const fa = await read("fa");
    const filters = [...fa.values()].flatMap((schema) => Object.entries(schema.properties));
    expect(filters.length).toBeGreaterThan(20);
    for (const [key, filter] of filters) {
      expect(filter.labelKey, key).not.toBeNull();
      expect(filter.label, key).toMatch(PERSIAN);
      if (filter.description) expect(filter.description, key).toMatch(PERSIAN);
    }

    const en = await read("en");
    expect(en.get("content.entries")!.properties.typeKey).toEqual({
      type: "string",
      label: "Content type",
      labelKey: "content_transfer.filter.content_type.label",
    });
    const forms = [...en.values()].find((schema) => schema.properties.formId)!;
    expect(forms).toMatchObject({ required: ["formId"], additionalProperties: false });
  });
});

describe("POST /admin/exports/ — a refused filter in the reader's language", () => {
  const refused = async (definitionKey: string, filters: object, locale: string) => {
    const res = await app.inject({
      method: "POST",
      url: "/admin/exports/",
      headers: { cookie, "accept-language": locale },
      payload: { definitionKey, format: "csv", filters },
    });
    expect(res.statusCode).toBe(400);
    return res.json().error;
  };

  it("🔴 L3 — names the filter by its label, with its key in `details`", async () => {
    expect(await refused("engagement.form_submissions", {}, "fa")).toMatchObject({
      key: "transfer.missing_filter",
      message: "این خروجی به صافی «فرم» نیاز دارد.",
      details: { filter: "formId" },
    });
    expect(await refused("seo.redirects", { enabled: "maybe" }, "en")).toMatchObject({
      key: "transfer.invalid_filter",
      message: "The value given for the filter “Enabled” is not valid.",
      details: { filter: "enabled" },
    });
    expect(await prisma.transferJob.count()).toBe(0);
  });
});

describe("GET /admin/imports/ — the importers in the reader's language", () => {
  it("🔴 L1 — an importer's own words are Persian, and its columns carry the exporter's keys", async () => {
    const fa = await get("/admin/imports/", "fa");
    expect(fa.statusCode).toBe(200);
    const redirects: Item = fa.json().importers.find((i: Item) => i.key === "seo.redirects");
    expect(redirects).toMatchObject({
      label: "تغییرمسیرها",
      labelKey: "content_transfer.import.seo_redirects.label",
      descriptionKey: "content_transfer.import.seo_redirects.description",
    });
    expect(redirects.columns.find((c) => c.key === "sourcePath")).toEqual(
      expect.objectContaining({
        label: "مسیر مبدأ",
        labelKey: "content_transfer.field.source_path",
      }),
    );
    for (const importer of fa.json().importers as Item[])
      for (const column of importer.columns) expect(column.label, column.key).toMatch(PERSIAN);

    // What must be chosen before a template or an upload: an exporter's filter, by its word.
    const entries: Item = fa.json().importers.find((i: Item) => i.key === "content.entries");
    expect(entries.columnParams).toEqual([
      expect.objectContaining({
        key: "typeKey",
        label: "نوع محتوا",
        labelKey: "content_transfer.filter.content_type.label",
      }),
    ]);
  });
});

describe("GET /admin/imports/{key}/template — the file keeps the literal header", () => {
  it("🔴 a template asked for in Persian has the English header the import matches on", async () => {
    const res = await get("/admin/imports/seo.redirects/template?format=csv", "fa");
    expect(res.statusCode).toBe(200);
    const header = res.body.replace(/^\uFEFF/, "").split(/\r?\n/)[0]!;
    expect(header).toContain("Source path");
    expect(header).not.toMatch(PERSIAN);
  });
});
