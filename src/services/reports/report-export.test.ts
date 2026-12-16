import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { csvCell } from "../../utils/csv.js";

/**
 * The RETIRED document builder, reproduced here on purpose (#955).
 *
 * This file compares today's export against the shape that preceded it, so it
 * needs the old writer — and the old writer was deleted from `src/utils/csv.ts`
 * because it did RFC-4180 quoting and no formula neutralisation, which is the
 * defect #955 reports. Keeping it as a fixture of the thing being compared
 * against is honest; keeping it where production code could import it was not.
 */
function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
import { UTF8_BOM } from "../../lib/spreadsheet/csv-writer.js";
import { buildExportFile } from "../export/build-file.js";
import { columnIsPersonal } from "../export/personal-columns.js";
import type { ExportRunContext } from "../export/types.js";
import { taxReports } from "./definitions/tax.report.js";
import { peopleReports } from "./definitions/people.reports.js";
import { buildSalesReport, buildTaxReport, type ReportOrder } from "./report-aggregate.js";
import { UTC_GREGORIAN } from "./period.js";
import {
  reportExportDefinitionKey,
  reportFileStem,
  reportKeyOfTransfer,
  toExportColumn,
} from "./report-export.service.js";
import type { ReportColumn, ReportRow } from "./types.js";
import { composeFirstParty } from "../../../test/helpers/composition.js";

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * A report is an EXPORT, not a rendering (M43 T43.3d; T43.1f AC3 carried over).
 *
 * ## What replaced what, and what this file now holds it to
 *
 * `taxReportToCsv` and `salesReportToCsv` were per-report CSV writers — the
 * anti-precedent this milestone was written against, a reporter that owns its
 * own export behaviour, which is how two export mechanisms end up in one
 * codebase. M43 deleted both and put ONE renderer behind the reports' declared
 * columns. T43.3d deletes that renderer too: M42's engine writes the file, and
 * a report contributes columns and rows and nothing else.
 *
 * So "the CSV is unchanged" is asserted where it is still meaningful — the
 * VALUES. Both retired writers are reproduced below verbatim as the pre-change
 * fixture, and the assertion is that the data rows M42's writer produces are
 * byte-identical to theirs. What changed, deliberately and documented under
 * T43.3d AC2, is the HEADER: the file now carries each column's label, as every
 * other export in the system does, instead of a snake_case key. A reader
 * importing the figures gets the same figures; a reader importing by column
 * name reads a label.
 */

// --- the retired writers, kept verbatim as the fixture -----------------------

interface FixtureComponent {
  key: string;
  label: string;
  percent: number;
  amountMinor: number;
}

function retiredTaxReportToCsv(report: ReturnType<typeof buildTaxReport>): string {
  const header = [
    "period",
    "jurisdiction",
    "bucket",
    "currency",
    "net_minor",
    "tax_minor",
    "gross_minor",
    "refunded_minor",
    "orders",
    "component",
    "component_percent",
    "component_tax_minor",
  ];
  const rows: string[][] = [];
  for (const g of report.groups) {
    const line = (component: string, percent: string, componentTax: string): string[] => [
      g.period,
      g.jurisdiction,
      g.bucket,
      g.currency,
      String(g.netMinor),
      String(g.taxMinor),
      String(g.grossMinor),
      String(g.refundedMinor),
      String(g.orders),
      component,
      percent,
      componentTax,
    ];
    if (g.components.length === 0) rows.push(line("", "", ""));
    else
      for (const c of g.components as FixtureComponent[])
        rows.push(line(c.key, String(c.percent), String(c.amountMinor)));
  }
  return toCsv([header, ...rows]);
}

function retiredSalesReportToCsv(report: ReturnType<typeof buildSalesReport>): string {
  const header = [
    "period",
    "currency",
    "customer_group",
    "supply_kind",
    "net_minor",
    "tax_minor",
    "gross_minor",
    "refunded_minor",
    "orders",
  ];
  const rows = report.rows.map((r) => [
    r.period,
    r.currency,
    r.customerGroup,
    r.supplyKind,
    String(r.netMinor),
    String(r.taxMinor),
    String(r.grossMinor),
    String(r.refundedMinor),
    String(r.orders),
  ]);
  return toCsv([header, ...rows]);
}

// --- the orders both sides are computed from ---------------------------------

const orders: ReportOrder[] = [
  {
    at: new Date("2026-03-05T10:00:00Z"),
    currency: "EUR",
    netMinor: 10000,
    taxMinor: 2200,
    grossMinor: 12200,
    jurisdiction: "IT",
    zoneKey: "eu",
    bucket: "taxable",
    supplyKind: "PHYSICAL",
    customerGroupKey: "retail",
    components: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 2200 }],
    refundedMinor: 0,
    refunds: [],
    undatedRefundedMinor: 0,
  },
  {
    at: new Date("2026-03-09T10:00:00Z"),
    currency: "EUR",
    netMinor: 5000,
    taxMinor: 0,
    grossMinor: 5000,
    jurisdiction: "US",
    zoneKey: null,
    bucket: "export",
    supplyKind: "PHYSICAL",
    customerGroupKey: null,
    components: [],
    refundedMinor: 1000,
    refunds: [{ at: new Date("2026-04-02T10:00:00Z"), amountMinor: 1000 }],
    undatedRefundedMinor: 0,
  },
];

/** The definitions' own flattening, without going near a database. */
function flattenTax(): ReportRow[] {
  const report = buildTaxReport(orders, "month", UTC_GREGORIAN);
  return report.groups.flatMap((g): ReportRow[] => {
    const base: ReportRow = {
      period: g.period,
      jurisdiction: g.jurisdiction,
      bucket: g.bucket,
      currency: g.currency,
      netMinor: g.netMinor,
      taxMinor: g.taxMinor,
      grossMinor: g.grossMinor,
      refundedMinor: g.refundedMinor,
      orders: g.orders,
    };
    if (g.components.length === 0) {
      return [{ ...base, component: null, componentPercent: null, componentTaxMinor: null }];
    }
    return g.components.map((c) => ({
      ...base,
      component: c.key,
      componentPercent: c.percent,
      componentTaxMinor: c.amountMinor,
    }));
  });
}

const [taxDefinition, salesDefinition] = taxReports;
const [customerValue] = peopleReports;

/** Write rows through M42's engine and read the file back. */
async function writeCsv(
  label: string,
  columns: readonly ReportColumn[],
  rows: readonly ReportRow[],
): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "m43-report-export-"));
  const path = join(directory, "out.csv");
  try {
    const exportColumns = columns.map((column) => toExportColumn("test.report", column));
    const context = {
      filters: {},
      scope: {
        scope: "all" as const,
        orgScope: "own_org" as const,
        where: {},
        organizationId: "org",
        actorId: "actor",
      },
      columns: exportColumns,
      batchSize: 2,
      now: new Date("2026-04-01T00:00:00Z"),
    } satisfies ExportRunContext;
    await buildExportFile({
      definition: {
        label,
        page: (ctx, after) => {
          const start = after === null ? 0 : Number(after);
          const end = Math.min(rows.length, start + ctx.batchSize);
          return Promise.resolve({
            rows: rows.slice(start, end).map((row) => ({ ...row })),
            nextCursor: end >= rows.length ? null : String(end),
          });
        },
      },
      format: "csv",
      context,
      destinationPath: path,
      totalRows: rows.length,
    });
    return await readFile(path, "utf8");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The data rows of a written file — everything after the header. */
function bodyOf(csv: string): string {
  return csv.replace(UTF8_BOM, "").split("\r\n").slice(1).join("\r\n");
}

/** The data rows of a retired writer's document. */
function retiredBody(csv: string): string {
  return csv.split("\r\n").slice(1).join("\r\n");
}

describe("the export engine reproduces the retired writers' VALUES (T43.3d AC2)", () => {
  it("the tax report's data rows are byte-identical to the pre-change writer's", async () => {
    const written = await writeCsv("Tax", taxDefinition!.columns, flattenTax());
    expect(bodyOf(written)).toBe(
      retiredBody(retiredTaxReportToCsv(buildTaxReport(orders, "month", UTC_GREGORIAN))),
    );
  });

  it("the sales report's data rows are byte-identical to the pre-change writer's", async () => {
    const report = buildSalesReport(orders, "month", UTC_GREGORIAN);
    const rows: ReportRow[] = report.rows.map((r) => ({ ...r }));
    const written = await writeCsv("Sales", salesDefinition!.columns, rows);
    expect(bodyOf(written)).toBe(retiredBody(retiredSalesReportToCsv(report)));
  });

  it("the header is the columns' LABELS now — the documented change", async () => {
    const written = await writeCsv("Tax", taxDefinition!.columns, []);
    expect(written.replace(UTF8_BOM, "").split("\r\n")[0]).toBe(
      toCsv([taxDefinition!.columns.map((column) => column.label)]),
    );
  });

  it("the column SET and its order are unchanged — nothing was lost in the move", () => {
    expect(taxDefinition!.columns.map((column) => column.key)).toEqual([
      "period",
      "jurisdiction",
      "bucket",
      "currency",
      "netMinor",
      "taxMinor",
      "grossMinor",
      "refundedMinor",
      "orders",
      "component",
      "componentPercent",
      "componentTaxMinor",
    ]);
  });
});

describe("a report column, in the exporter's vocabulary", () => {
  it("an aggregate is COMPUTED, so it is not treated as a person's column", () => {
    const column = toExportColumn("commerce.best_sellers", {
      key: "units",
      label: "Units",
      type: "integer",
    });
    expect(column.source).toBeUndefined();
    expect(column.computed).toContain("commerce.best_sellers");
    expect(columnIsPersonal(column)).toBe(false);
  });

  it("a column reading a person's field carries its SOURCE, and derives as personal", () => {
    const email = customerValue!.columns.find((column) => column.key === "email");
    expect(email?.source).toEqual({ model: "User", column: "email" });
    expect(columnIsPersonal(toExportColumn(customerValue!.key, email!))).toBe(true);
  });

  it("keeps a money column's currencyKey, so a figure cannot lose its unit", () => {
    const total = customerValue!.columns.find((column) => column.key === "totalMinor");
    expect(toExportColumn(customerValue!.key, total!).currencyKey).toBe("currency");
  });

  it("carries a percent through as a number — M42's writers have no percent type", () => {
    expect(toExportColumn("x.y", { key: "rate", label: "Rate", type: "percent" }).type).toBe(
      "number",
    );
  });
});

describe("a report's transfer job names itself apart from an exporter's", () => {
  it("round-trips the report key through the namespaced definition key", () => {
    const key = reportExportDefinitionKey("commerce.best_sellers");
    expect(key).toBe("report:commerce.best_sellers");
    expect(reportKeyOfTransfer(key)).toBe("commerce.best_sellers");
  });

  it("reads an exporter's key as NOT a report's, so the two registries cannot collide", () => {
    expect(reportKeyOfTransfer("people.customers")).toBeNull();
  });

  it("makes a filename stem with no dot or underscore in it", () => {
    expect(reportFileStem("commerce.best_sellers")).toBe("commerce-best-sellers");
    expect(reportFileStem("commerce.best_sellers")).toMatch(/^[a-z][a-z0-9-]*$/);
  });
});

/**
 * The anti-precedent assertion (T43.3d AC5).
 *
 * By inspection was what the breakdown asked for, and by inspection is what
 * rots: a per-report writer added next year would pass every other test in this
 * suite. So the source tree is scanned instead. The rule is narrow on purpose —
 * a report may not carry code that turns rows into a file, whatever it is
 * called — because the failure it guards against is somebody adding a second
 * export mechanism, not somebody naming a function badly.
 */
describe("no report-specific renderer exists anywhere (T43.3d AC5)", () => {
  const REPORTS = join(process.cwd(), "src", "services", "reports");

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
    });
  }

  it("nothing under services/reports writes a CSV or a spreadsheet", () => {
    const offenders = walk(REPORTS).filter((file) => {
      const source = readFileSync(file, "utf8");
      return (
        /\btoCsv\b|\bcsvCell\b|createSpreadsheetWriter|new CsvWriter|new XlsxWriter/.test(source) ||
        /function \w*ToCsv\b/.test(source)
      );
    });
    expect(
      offenders,
      offenders.length === 0
        ? ""
        : "A report must DECLARE its columns and let M42's engine write the file. " +
            `These build one themselves:\n${offenders.join("\n")}`,
    ).toEqual([]);
  });

  it("the retired renderer module is gone rather than merely unused", () => {
    expect(walk(REPORTS).some((file) => file.endsWith("report-columns.ts"))).toBe(false);
  });
});
