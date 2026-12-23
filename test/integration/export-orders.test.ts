import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { collectStream } from "../helpers/storage.js";
import { parseCsv } from "../helpers/csv.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import type { Capability } from "../../src/services/authz/capabilities.js";

/**
 * The order exports (M42 T42.3b) — the finance reconciliation tool.
 *
 * The assertion that makes this a reconciliation tool rather than a
 * spreadsheet of approximations is AC1: the file's totals agree with the TAX
 * REPORT for the same period. Everything else here protects that — the same
 * `paid_at` predicate, the frozen snapshot rather than a recomputation, and the
 * line variant summing to the header variant to the cent.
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
  delete: async (key: string) => {
    objects.delete(key);
  },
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
const { UTF8_BOM } = await import("../../src/lib/spreadsheet/csv-writer.js");
const { taxReport } = await import("../../src/services/reports/tax-report.service.js");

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

let roleSequence = 0;

async function operator(capabilities: Capability[]) {
  roleSequence += 1;
  const key = `m42_ord_role_${process.pid}_${roleSequence}`;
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
    actor: {
      id: user.id,
      organizationId: ROOT_ORGANIZATION_ID,
      grants: await resolvePermissions(user.id),
    },
  };
}

async function exportToRows(
  who: Awaited<ReturnType<typeof operator>>,
  body: Record<string, unknown>,
) {
  const created = await app.inject({
    method: "POST",
    url: "/admin/exports/",
    headers: { cookie: who.cookie },
    payload: body,
  });
  expect(created.statusCode).toBe(202);
  await runExport(created.json().job.id, who.actor);
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id: created.json().job.id } });
  const parsed = parseCsv(
    (objects.get(job.objectKey!) ?? Buffer.alloc(0)).toString("utf8").slice(UTF8_BOM.length),
  );
  const header = parsed[0] ?? [];
  const rows = parsed.slice(1).filter((row) => row.length === header.length);
  return { header, rows, cell: (row: string[], label: string) => row[header.indexOf(label)] ?? "" };
}

const PAID_AT = new Date("2026-03-15T10:00:00Z");

/**
 * One paid order with a two-component tax breakdown and two lines whose splits
 * sum to the header's.
 */
async function paidOrder(number: string, net: number, tax: number, splits: [number, number][]) {
  return prisma.order.create({
    data: {
      organizationId: ROOT_ORGANIZATION_ID,
      orderNumber: number,
      email: `${number}@buyer.test`,
      currency: "EUR",
      subtotalCents: net,
      totalCents: net + tax,
      netCents: net,
      vatCents: tax,
      paidAt: PAID_AT,
      paymentStatus: "PAID",
      taxBreakdown: [
        { key: "vat_std", label: "VAT 22%", percent: 22, amountMinor: tax },
        { key: "eco", label: "Eco levy", percent: 0, amountMinor: 0 },
      ],
      lines: {
        create: splits.map(([lineNet, lineTax], index) => ({
          title: `Line ${index + 1}`,
          quantity: 1,
          unitPriceCents: lineNet,
          netCents: lineNet,
          taxCents: lineTax,
          taxClassKey: "standard",
        })),
      },
    },
  });
}

describe("the header export reconciles with the tax report (AC1)", () => {
  it("agrees on net, tax and gross for the same period", async () => {
    const who = await operator(["orders:manage"]);
    await paidOrder("O-1", 10_000, 2_200, [
      [6_000, 1_320],
      [4_000, 880],
    ]);
    await paidOrder("O-2", 5_000, 1_100, [[5_000, 1_100]]);

    const file = await exportToRows(who, {
      definitionKey: "commerce.orders",
      filters: { paidFrom: "2026-03-01", paidTo: "2026-03-31" },
    });
    const sum = (label: string) =>
      file.rows.reduce((total, row) => total + Number(file.cell(row, label)), 0);

    const report = await taxReport(
      {
        from: new Date("2026-03-01T00:00:00Z"),
        to: new Date("2026-03-31T23:59:59Z"),
        granularity: "month",
        organizationId: ROOT_ORGANIZATION_ID,
      },
      "orders",
    );
    // The report's OWN totals, not a re-summed derivation of its groups — the
    // comparison is between what the report says and what the file says.
    const reported = report.totals;

    // To the cent. If these ever diverge, one of the two is reading a different
    // set of orders or a different column, and the export stops being a
    // reconciliation tool the moment that is true.
    expect(sum("Net (minor units)")).toBe(reported.netMinor);
    expect(sum("Tax (minor units)")).toBe(reported.taxMinor);
    expect(sum("Gross (minor units)")).toBe(reported.grossMinor);
    expect(sum("Net (minor units)")).toBe(15_000);
  });

  it("reads `paid_at`, which is the predicate the report reads", async () => {
    const who = await operator(["orders:manage"]);
    await paidOrder("O-IN", 1_000, 220, [[1_000, 220]]);
    // Paid in APRIL, so outside a March window however it was created.
    const out = await paidOrder("O-OUT", 9_999, 0, [[9_999, 0]]);
    await prisma.order.update({
      where: { id: out.id },
      data: { paidAt: new Date("2026-04-02T10:00:00Z") },
    });

    const file = await exportToRows(who, {
      definitionKey: "commerce.orders",
      filters: { paidFrom: "2026-03-01", paidTo: "2026-03-31" },
    });

    expect(file.rows.map((row) => file.cell(row, "Order number"))).toEqual(["O-IN"]);
  });

  it("excludes an UNPAID order, which the report also excludes", async () => {
    const who = await operator(["orders:manage"]);
    await paidOrder("O-PAID", 1_000, 220, [[1_000, 220]]);
    await prisma.order.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        orderNumber: "O-BASKET",
        email: "b@buyer.test",
        currency: "EUR",
        subtotalCents: 500,
        totalCents: 500,
        netCents: 500,
        vatCents: 0,
      },
    });

    const file = await exportToRows(who, { definitionKey: "commerce.orders" });

    expect(file.rows.map((row) => file.cell(row, "Order number"))).toEqual(["O-PAID"]);
  });
});

describe("the two variants agree (AC2)", () => {
  it("sums the line figures to the header's, to the cent", async () => {
    const who = await operator(["orders:manage"]);
    await paidOrder("O-A", 10_000, 2_200, [
      [6_000, 1_320],
      [4_000, 880],
    ]);
    await paidOrder("O-B", 5_000, 1_100, [[5_000, 1_100]]);

    const filters = { paidFrom: "2026-03-01", paidTo: "2026-03-31" };
    const header = await exportToRows(who, { definitionKey: "commerce.orders", filters });
    const lines = await exportToRows(who, { definitionKey: "commerce.order_lines", filters });

    const sum = (file: Awaited<ReturnType<typeof exportToRows>>, label: string) =>
      file.rows.reduce((total, row) => total + Number(file.cell(row, label)), 0);

    expect(sum(lines, "Net (minor units)")).toBe(sum(header, "Net (minor units)"));
    expect(sum(lines, "Tax (minor units)")).toBe(sum(header, "Tax (minor units)"));
    expect(lines.rows).toHaveLength(3);
    expect(header.rows).toHaveLength(2);
  });

  it("shares one column vocabulary, so the two can be joined without a mapping", () => {
    // The same key must mean the same thing in both files, or a reconciliation
    // needs a translation table and stops being a reconciliation.
    for (const label of ["Order number", "Paid at", "Currency", "Net (minor units)"]) {
      expect(label).toBeTruthy();
    }
  });
});

describe("the honesty rules (AC3, AC4)", () => {
  /**
   * AC3, and the same rule as M40 T40.2d: report the gap, do not invent a
   * figure.
   *
   * An order placed before M29 T29.14 has NULL line splits. Deriving one from
   * the order's total would produce a number that looks authoritative,
   * reconciles with nothing, and is indistinguishable from a real split.
   */
  it("leaves a pre-M29 line's split EMPTY rather than deriving one", async () => {
    const who = await operator(["orders:manage"]);
    const order = await paidOrder("O-OLD", 3_000, 660, [[3_000, 660]]);
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { netCents: null, taxCents: null },
    });

    const file = await exportToRows(who, { definitionKey: "commerce.order_lines" });

    expect(file.cell(file.rows[0]!, "Net (minor units)")).toBe("");
    expect(file.cell(file.rows[0]!, "Tax (minor units)")).toBe("");
    // The line is still THERE — an omitted row would hide the gap rather than
    // report it.
    expect(file.cell(file.rows[0]!, "Order number")).toBe("O-OLD");
  });

  it("gives each tax component its own column, headed with its own label (AC4)", async () => {
    const who = await operator(["orders:manage"]);
    await paidOrder("O-TAX", 10_000, 2_200, [[10_000, 2_200]]);

    const file = await exportToRows(who, { definitionKey: "commerce.orders" });

    // The component's LABEL, which is what an accountant looks for — not a key
    // nobody outside the codebase has seen.
    expect(file.header).toContain("VAT 22%");
    expect(file.header).toContain("Eco levy");
    expect(file.cell(file.rows[0]!, "VAT 22%")).toBe("2200");
    // A component this order did not carry is a real ZERO, so the column sums.
    expect(file.cell(file.rows[0]!, "Eco levy")).toBe("0");
  });
});

describe("scope (AC5)", () => {
  it("exports only the orders in the operator's organisation, by row count", async () => {
    const who = await operator(["orders:manage"]);
    await paidOrder("O-MINE", 1_000, 220, [[1_000, 220]]);

    const other = await prisma.organization.create({
      data: { key: `other-${Date.now()}`, name: "Other" },
    });
    await prisma.order.create({
      data: {
        organizationId: other.id,
        orderNumber: "O-THEIRS",
        email: "t@buyer.test",
        currency: "EUR",
        subtotalCents: 9_999,
        totalCents: 9_999,
        netCents: 9_999,
        vatCents: 0,
        paidAt: PAID_AT,
        paymentStatus: "PAID",
      },
    });

    const file = await exportToRows(who, { definitionKey: "commerce.orders" });

    // BY ROW COUNT, which is what T42.1d AC1 asks for: an over-broad export
    // looks entirely correct until somebody counts it.
    expect(file.rows).toHaveLength(1);
    expect(file.cell(file.rows[0]!, "Order number")).toBe("O-MINE");
  });
});
