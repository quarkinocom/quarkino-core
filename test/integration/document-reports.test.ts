import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { issueCreditNote } = await import("../../src/services/invoice/credit-note.service.js");
const { taxReport, salesReport, reconcileSources, configuredReportSource, REPORT_SOURCE_KEY } =
  await import("../../src/services/reports/tax-report.service.js");
const { getMyInvoice } = await import("../../src/services/order/order-invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { ROOT_ORGANIZATION_ID } = await import("../../src/services/organization/constants.js");

/**
 * Reports over stored documents, and the endpoint reading one (M40 T40.2e, T40.3d).
 *
 * The headline property is AC2 of T40.3d and it is the one a naive
 * implementation fails: a credit note issued in a later period than its invoice
 * belongs to the LATER period. Attributing it to the invoice's period silently
 * restates a closed one, which is a serious matter and the first thing an
 * accountant checks.
 */
describe("reports over documents (M40 T40.3d)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  const WINDOW = {
    from: new Date(Date.UTC(2026, 0, 1)),
    to: new Date(Date.UTC(2027, 11, 31)),
    granularity: "month" as const,
    organizationId: ROOT_ORGANIZATION_ID,
  };

  async function invoiceAt(number: string, at: Date, lines?: { net: number; tax: number }[]) {
    const order = await makeFiscalOrder({
      number,
      paidAt: at,
      lines: (lines ?? [{ net: 100_00, tax: 22_00 }]).map((line, index) => ({
        title: `Piece ${index}`,
        unitPriceMinor: line.net + line.tax,
        netMinor: line.net,
        taxMinor: line.tax,
      })),
    });
    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at, effectiveAt: at }),
    );
    return invoice!.id;
  }

  const creditAt = (invoiceId: string, at: Date, grossMinor: number, reference: string) =>
    prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor },
        refundReference: reference,
        at,
      }),
    );

  // --- AC1: a worked end-to-end example -------------------------------------

  it("nets a period of invoices and credit notes against a worked example", async () => {
    // Two invoices in March: 122.00 and 61.00 gross. One credit of 30.50 in
    // March against the first. Charged: 183.00 gross, 150.00 net, 33.00 tax.
    // Credited: 30.50 gross. Net position: 152.50.
    const march = new Date(Date.UTC(2026, 2, 10));
    const first = await invoiceAt("ORD-A1", march);
    await invoiceAt("ORD-A2", march, [{ net: 50_00, tax: 11_00 }]);
    await creditAt(first, new Date(Date.UTC(2026, 2, 20)), 30_50, "re_a1");

    const report = await taxReport(WINDOW, "documents");
    const marchGroups = report.groups.filter((group) => group.period === "2026-03");
    expect(marchGroups).toHaveLength(1);

    const group = marchGroups[0]!;
    expect(group.grossMinor).toBe(183_00);
    expect(group.netMinor).toBe(150_00);
    expect(group.taxMinor).toBe(33_00);
    expect(group.refundedMinor).toBe(30_50);
    // The net position is the reader's subtraction, and both figures survive so
    // it can be taken apart again. A single netted number cannot.
    expect(group.grossMinor - group.refundedMinor).toBe(152_50);
  });

  // --- AC2: a cross-period credit note --------------------------------------

  it("puts a credit note in its OWN period and leaves the earlier one untouched", async () => {
    const december = new Date(Date.UTC(2026, 11, 15));
    const february = new Date(Date.UTC(2027, 1, 10));
    const invoiceId = await invoiceAt("ORD-B1", december);
    await creditAt(invoiceId, february, 61_00, "re_b1");

    const report = await taxReport(WINDOW, "documents");
    const decemberGroup = report.groups.find((group) => group.period === "2026-12");
    const februaryGroup = report.groups.find((group) => group.period === "2027-02");

    // December is exactly what it was when it closed.
    expect(decemberGroup?.grossMinor).toBe(122_00);
    expect(decemberGroup?.refundedMinor).toBe(0);
    // The credit lands in February, where it was issued.
    expect(februaryGroup?.refundedMinor).toBe(61_00);
    expect(februaryGroup?.grossMinor).toBe(0);
  });

  // --- AC3: netting is per rate ---------------------------------------------

  it("nets per rate, so each rate balances independently", async () => {
    const at = new Date(Date.UTC(2026, 5, 1));
    const order = await makeFiscalOrder({
      number: "ORD-C1",
      paidAt: at,
      lines: [
        { title: "Standard", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 },
        { title: "Reduced", unitPriceMinor: 110_00, netMinor: 100_00, taxMinor: 10_00 },
      ],
      components: [
        { key: "vat_standard", label: "VAT 22%", percent: 22, amountMinor: 22_00 },
        { key: "vat_reduced", label: "VAT 10%", percent: 10, amountMinor: 10_00 },
      ],
    });
    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at, effectiveAt: at }),
    );
    await creditAt(invoice!.id, at, 116_00, "re_c1");

    const report = await taxReport(WINDOW, "documents");
    const group = report.groups.find((g) => g.period === "2026-06")!;

    // Charged, per rate.
    expect(group.components.map((c) => [c.key, c.amountMinor])).toEqual([
      ["vat_standard", 22_00],
      ["vat_reduced", 10_00],
    ]);
    // Credited, per rate — kept beside the charged figures rather than
    // subtracted from them, so a VAT return can read both.
    const credited = new Map(group.creditedComponents.map((c) => [c.key, c.amountMinor]));
    expect(credited.get("vat_standard")).toBeGreaterThan(0);
    expect(credited.get("vat_reduced")).toBeGreaterThan(0);
    expect([...credited.values()].reduce((sum, value) => sum + value, 0)).toBeGreaterThan(0);
  });

  // --- AC4: reverse charge ---------------------------------------------------

  it("reports a reverse-charge invoice and its credit note with zero tax and correct net", async () => {
    const at = new Date(Date.UTC(2026, 6, 1));
    const order = await makeFiscalOrder({
      number: "ORD-D1",
      paidAt: at,
      reverseCharge: true,
      countryCode: "DE",
      components: [],
      lines: [{ title: "Consultancy", unitPriceMinor: 500_00, netMinor: 500_00, taxMinor: 0 }],
    });
    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at, effectiveAt: at }),
    );
    await creditAt(invoice!.id, at, 200_00, "re_d1");

    const report = await taxReport(WINDOW, "documents");
    const group = report.groups.find((g) => g.bucket === "reverse_charge")!;

    expect(group).toBeDefined();
    expect(group.taxMinor).toBe(0);
    expect(group.netMinor).toBe(500_00);
    expect(group.refundedMinor).toBe(200_00);
    // Never mixed into the taxable base — the sale was never part of it.
    expect(report.groups.some((g) => g.bucket === "taxable")).toBe(false);
  });

  it("reads the treatment from the DOCUMENT, not from the order's snapshot", async () => {
    const at = new Date(Date.UTC(2026, 6, 1));
    const order = await makeFiscalOrder({
      number: "ORD-D2",
      paidAt: at,
      reverseCharge: true,
      countryCode: "DE",
      components: [],
      lines: [{ title: "Consultancy", unitPriceMinor: 500_00, netMinor: 500_00, taxMinor: 0 }],
    });
    const reloaded = await findOrderById(order.id);
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!, { at, effectiveAt: at }));

    // The order's snapshot is rewritten underneath. The document is what was
    // issued, so the report must not move.
    await prisma.order.update({
      where: { id: order.id },
      data: { rulesSnapshot: { version: 1, tax: { treatment: { reverseCharge: false } } } },
    });

    const report = await taxReport(WINDOW, "documents");
    expect(report.groups.every((group) => group.bucket === "reverse_charge")).toBe(true);
  });

  it("groups the sales report by the document's own figures", async () => {
    const at = new Date(Date.UTC(2026, 3, 5));
    const invoiceId = await invoiceAt("ORD-E1", at);
    await creditAt(invoiceId, at, 22_00, "re_e1");

    const report = await salesReport(WINDOW, "documents");
    const row = report.rows.find((r) => r.period === "2026-04")!;
    expect(row.grossMinor).toBe(122_00);
    expect(row.refundedMinor).toBe(22_00);
    expect(row.customerGroup).toBe("retail");
  });
});

describe("reconciling the two report sources (M40 T40.2e)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  const WINDOW = {
    from: new Date(Date.UTC(2026, 0, 1)),
    to: new Date(Date.UTC(2027, 11, 31)),
    granularity: "month" as const,
    organizationId: ROOT_ORGANIZATION_ID,
  };

  async function invoiced(number: string, at: Date) {
    const order = await makeFiscalOrder({
      number,
      paidAt: at,
      lines: [{ title: "Piece", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at, effectiveAt: at }),
    );
    return { orderId: order.id, invoiceId: invoice!.id };
  }

  // --- AC2: zero difference when both sources describe the same sales -------

  it("reports zero difference in every bucket when there are no credit notes", async () => {
    await invoiced("ORD-F1", new Date(Date.UTC(2026, 2, 10)));
    await invoiced("ORD-F2", new Date(Date.UTC(2026, 2, 11)));

    const result = await reconcileSources(WINDOW);
    expect(result.ok).toBe(true);
    for (const row of result.rows) {
      expect(row.difference).toEqual({ netMinor: 0, taxMinor: 0, grossMinor: 0 });
      expect(row.explanation).toBeNull();
    }
  });

  // --- AC3: a difference with credit notes is EXPLAINED, not ignored --------

  it("explains a difference in a period containing credit notes", async () => {
    const at = new Date(Date.UTC(2026, 2, 10));
    const { orderId, invoiceId } = await invoiced("ORD-G1", at);
    await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 61_00 },
        refundReference: "re_g1",
        at: new Date(Date.UTC(2026, 4, 2)),
      }),
    );
    // The order-derived source knows the refund from its ATTEMPT row (#963) —
    // one row per refund, with its own date and amount, which is what both real
    // refund paths write under the order's lock.
    await prisma.order.update({ where: { id: orderId }, data: { refundedCents: 61_00 } });
    await prisma.orderEvent.create({
      data: { orderId, type: "refunded", createdAt: new Date(Date.UTC(2026, 4, 2)) },
    });
    await prisma.orderRefundAttempt.create({
      data: {
        orderId,
        outcome: "SUCCEEDED",
        amountMinor: 61_00,
        currencyCode: "EUR",
        refundedBeforeMinor: 0,
        providerKey: "stripe",
        providerRef: "pi_g1",
        idempotencyKey: `refund:order:${orderId}:0:6100`,
        claimedAt: new Date(Date.UTC(2026, 4, 2)),
        answeredAt: new Date(Date.UTC(2026, 4, 2)),
      },
    });

    const result = await reconcileSources(WINDOW);
    // "Clean" means every difference is EXPLAINED, not that every difference is
    // zero. An unexplained one is the finding.
    expect(result.ok).toBe(true);
  });

  it("flags a difference that nothing explains", async () => {
    const { orderId } = await invoiced("ORD-H1", new Date(Date.UTC(2026, 2, 10)));
    // An order whose money was changed underneath its document. The document is
    // right and the order is not, and the reconciliation is what surfaces it.
    await prisma.order.update({
      where: { id: orderId },
      data: { netCents: 999_00, vatCents: 1_00, totalCents: 1000_00 },
    });

    const result = await reconcileSources(WINDOW);
    expect(result.ok).toBe(false);
    const differing = result.rows.find(
      (row) => row.difference.grossMinor !== 0 || row.difference.netMinor !== 0,
    );
    expect(differing).toBeDefined();
    expect(differing!.explanation).toBeNull();
  });

  // --- the source is configuration -------------------------------------------

  it("defaults to the order source, so an instance that has not backfilled is unchanged", async () => {
    expect(await configuredReportSource()).toBe("orders");
  });

  it("switches to documents on a setting, with no deploy", async () => {
    await prisma.setting.upsert({
      where: { key: REPORT_SOURCE_KEY },
      update: { value: "documents" },
      create: {
        key: REPORT_SOURCE_KEY,
        value: "documents",
        group: "commerce",
        type: "TEXT",
        label: "Report source",
      },
    });
    expect(await configuredReportSource()).toBe("documents");
  });
});

describe("the invoice endpoint reads the stored document (M40 T40.2e)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function customerOrder(number: string) {
    const user = await prisma.user.create({
      data: { email: `${number}@example.test`, firstName: "Giulia", lastName: "Rossi" },
    });
    const order = await makeFiscalOrder({
      number,
      userId: user.id,
      email: `${number}@example.test`,
      lines: [
        {
          title: "Nero Tote",
          reference: "NT-01",
          unitPriceMinor: 122_00,
          netMinor: 100_00,
          taxMinor: 22_00,
        },
      ],
    });
    return { user, order };
  }

  // --- AC1: the response shape is unchanged ---------------------------------

  it("returns the same shape whether the document is stored or computed", async () => {
    const { user, order } = await customerOrder("ORD-I1");

    // Before: the computed answer, of an order that has held a number since then.
    await prisma.order.update({
      where: { id: order.id },
      data: { invoiceNumber: "INV-2024-000007" },
    });
    const computed = await getMyInvoice(user.id, order.id);

    const reloaded = await findOrderById(order.id);
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
    const stored = await getMyInvoice(user.id, order.id);

    // Same keys, same nesting — a contract test against the previous shape.
    expect(Object.keys(stored).sort()).toEqual(Object.keys(computed).sort());
    expect(Object.keys(stored.seller).sort()).toEqual(Object.keys(computed.seller).sort());
    expect(Object.keys(stored.totals).sort()).toEqual(Object.keys(computed.totals).sort());
    expect(Object.keys(stored.lines[0]!).sort()).toEqual(Object.keys(computed.lines[0]!).sort());
  });

  it("returns what was ISSUED, not what today's code would compute", async () => {
    const { user, order } = await customerOrder("ORD-I2");
    const reloaded = await findOrderById(order.id);
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));

    // Everything the computed path reads is rewritten.
    await prisma.setting.update({
      where: { key: "legal_name" },
      data: { value: "Somebody Else S.p.A." },
    });
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { title: "Renamed" },
    });

    const dto = await getMyInvoice(user.id, order.id);
    expect(dto.seller.legalName).toBe("Atelier Nero S.r.l.");
    expect(dto.lines[0]!.title).toBe("Nero Tote");
  });

  // --- AC4: an order without a document behaves as documented ----------------

  it("still answers for an order that has no stored document", async () => {
    const { user, order } = await customerOrder("ORD-I3");
    // The backfill reported this one as insufficient, or has not run yet. The
    // customer still sees the invoice they read before, under its number.
    await prisma.order.update({
      where: { id: order.id },
      data: { invoiceNumber: "INV-2024-000007" },
    });
    const dto = await getMyInvoice(user.id, order.id);
    expect(dto.invoiceNumber).toMatch(/^INV-/);
    expect(dto.totals.totalCents).toBe(122_00);
  });

  it("is still a 404 for another customer's order", async () => {
    const { order } = await customerOrder("ORD-I4");
    const other = await prisma.user.create({ data: { email: "other@example.test" } });
    const reloaded = await findOrderById(order.id);
    await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));

    // The ownership rule is unchanged by the source moving — a 404 rather than
    // a 403 that would confirm the order exists.
    await expect(getMyInvoice(other.id, order.id)).rejects.toMatchObject({
      messageKey: "order.not_found",
    });
  });
});
