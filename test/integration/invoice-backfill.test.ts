import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { backfillInvoices } = await import("../../src/services/invoice/backfill.service.js");
const { getMyInvoice } = await import("../../src/services/order/order-invoice.service.js");

/**
 * Backfilling history (M40 T40.2d).
 *
 * The rule the whole file is shaped around: **a fabricated historical invoice is
 * worse than a missing one.** It asserts facts nobody verified, and it is
 * immutable the moment it is written. So the interesting tests here are the ones
 * asserting that nothing was written.
 */
describe("the invoice backfill (M40 T40.2d)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function historicalOrder(
    number: string,
    invoiceNumber: string | null,
    overrides: Partial<Parameters<typeof makeFiscalOrder>[0]> = {},
  ) {
    const order = await makeFiscalOrder({
      number,
      userId: null,
      lines: [
        {
          title: "Nero Tote",
          reference: "NT-01",
          unitPriceMinor: 122_00,
          netMinor: 100_00,
          taxMinor: 22_00,
        },
      ],
      ...overrides,
    });
    if (invoiceNumber) {
      await prisma.order.update({ where: { id: order.id }, data: { invoiceNumber } });
    }
    return order;
  }

  // --- AC1: what it writes matches what the DTO produces today --------------

  it("produces a document matching the DTO the endpoint returns today, field by field", async () => {
    const user = await prisma.user.create({
      data: { email: "buyer@example.test", firstName: "Giulia", lastName: "Rossi" },
    });
    const order = await historicalOrder("ORD-9001", "INV-2026-000004", {
      userId: user.id,
      email: "buyer@example.test",
    });

    // What the endpoint says BEFORE the backfill — the current, computed answer.
    const dto = await getMyInvoice(user.id, order.id);

    await backfillInvoices();
    const document = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: order.id },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
    });

    expect(document.documentNumber).toBe(dto.invoiceNumber);
    expect(document.currency).toBe(dto.currency);
    expect(document.sellerLegalName).toBe(dto.seller.legalName);
    expect(document.sellerVatNumber).toBe(dto.seller.vatNumber);
    expect(document.sellerAddress).toBe(dto.seller.address);
    expect(document.sellerGoverningLaw).toBe(dto.seller.governingLaw);
    expect(document.buyerName).toBe(dto.customer.name);
    expect(document.buyerEmail).toBe(dto.customer.email);
    expect(document.netMinor).toBe(dto.totals.netCents);
    expect(document.taxMinor).toBe(dto.totals.vatCents);
    expect(document.grossMinor).toBe(dto.totals.totalCents);
    expect(document.discountMinor).toBe(dto.totals.discountCents);
    expect(document.shippingMinor).toBe(dto.totals.shippingCents);
    expect(document.reverseCharge).toBe(dto.reverseCharge);
    expect(document.taxNoteKey).toBe(dto.taxNoteKey);
    expect(document.lines.map((line) => line.title)).toEqual(dto.lines.map((line) => line.title));
    expect(document.lines.map((line) => line.netMinor)).toEqual(
      dto.lines.map((line) => line.netCents),
    );
  });

  it("keeps the number the order was already issued with", async () => {
    await historicalOrder("ORD-9101", "INV-2026-000042");
    await backfillInvoices();

    const document = await prisma.legalDocument.findFirstOrThrow({});
    // Reused, never reallocated: the document has been sent to a customer and
    // filed by their accountant.
    expect(document.documentNumber).toBe("INV-2026-000042");
    expect(document.number).toBe(42);
    expect(document.periodKey).toBe("2026");
    // And the counter was not touched by the reuse.
    const series = await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } });
    expect(series.currentValue).toBe(0);
  });

  it("dates the document from the order, not from the day the migration ran", async () => {
    const paidAt = new Date(Date.UTC(2026, 1, 14, 11, 0));
    await historicalOrder("ORD-9201", "INV-2026-000005", { paidAt });
    await backfillInvoices();

    const document = await prisma.legalDocument.findFirstOrThrow({});
    // A document stamped with the backfill's own date would claim a supply
    // happened on a day nothing happened.
    expect(document.issuedAt.toISOString()).toBe(paidAt.toISOString());
    expect(document.effectiveAt.toISOString()).toBe(paidAt.toISOString());
  });

  // --- AC2 / AC5: an insufficient order is reported, never approximated -----

  it("reports an order whose snapshot lacks a required field, and writes nothing", async () => {
    const order = await historicalOrder("ORD-9301", "INV-2026-000006");
    await prisma.order.update({ where: { id: order.id }, data: { rulesSnapshot: {} } });

    const result = await backfillInvoices();

    expect(result.issued).toBe(0);
    expect(result.insufficient).toHaveLength(1);
    expect(result.insufficient[0]!.orderNumber).toBe("ORD-9301");
    expect(result.insufficient[0]!.missing).toContain("rulesSnapshot");
    expect(await prisma.legalDocument.count()).toBe(0);
  });

  it("reports a pre-T29.14 order with null line splits rather than deriving its figures", async () => {
    const order = await historicalOrder("ORD-9401", "INV-2026-000007");
    // What an order placed before M29 T29.14 actually looks like — the schema
    // comment says the splits are null by design on those.
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { netCents: null, taxCents: null },
    });

    const result = await backfillInvoices();

    expect(result.issued).toBe(0);
    expect(result.insufficient).toHaveLength(1);
    const missing = result.insufficient[0]!.missing;
    // Named per LINE: "some line is missing its split" is not a report anybody
    // can act on.
    expect(missing.some((field) => field.endsWith(".netCents"))).toBe(true);
    expect(missing.some((field) => field.endsWith(".taxCents"))).toBe(true);
    expect(await prisma.legalDocument.count()).toBe(0);
  });

  it("reports a number it cannot parse rather than reinterpreting it", async () => {
    await historicalOrder("ORD-9501", "LEGACY/2019/7");

    const result = await backfillInvoices();

    expect(result.issued).toBe(0);
    expect(result.unparseable).toHaveLength(1);
    expect(result.unparseable[0]!.invoiceNumber).toBe("LEGACY/2019/7");
    expect(await prisma.legalDocument.count()).toBe(0);
  });

  it("backfills the sound orders and reports the unsound ones in the same run", async () => {
    await historicalOrder("ORD-9601", "INV-2026-000001");
    const broken = await historicalOrder("ORD-9602", "INV-2026-000002");
    await prisma.orderLine.updateMany({
      where: { orderId: broken.id },
      data: { netCents: null, taxCents: null },
    });
    await historicalOrder("ORD-9603", "INV-2026-000003");

    const result = await backfillInvoices();

    // One bad order does not stop the run — it is reported and the rest proceed.
    expect(result.issued).toBe(2);
    expect(result.insufficient).toHaveLength(1);
    expect(await prisma.legalDocument.count()).toBe(2);
  });

  // --- AC3: run twice, no duplicates ----------------------------------------

  it("creates no duplicate when run twice", async () => {
    await historicalOrder("ORD-9701", "INV-2026-000008");

    const first = await backfillInvoices();
    const second = await backfillInvoices();

    expect(first.issued).toBe(1);
    expect(second.issued).toBe(0);
    expect(second.skipped).toBe(1);
    expect(await prisma.legalDocument.count()).toBe(1);
  });

  // --- AC4: a dry run reports what the real run would do --------------------

  it("writes nothing on a dry run, and reports what the real run would do", async () => {
    await historicalOrder("ORD-9801", "INV-2026-000009");
    const broken = await historicalOrder("ORD-9802", "INV-2026-000010");
    await prisma.order.update({ where: { id: broken.id }, data: { rulesSnapshot: {} } });

    const dry = await backfillInvoices({ dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(await prisma.legalDocument.count()).toBe(0);

    const real = await backfillInvoices();
    // The same verdicts, because both runs ask the same pure function. A dry run
    // that could disagree with the real one is worth nothing.
    expect(real.scanned).toBe(dry.scanned);
    expect(real.issued).toBe(dry.issued);
    expect(real.insufficient.map((row) => row.orderNumber)).toEqual(
      dry.insufficient.map((row) => row.orderNumber),
    );
  });

  // --- AC6: resumable --------------------------------------------------------

  it("resumes without redoing work when interrupted midway", async () => {
    for (const [index, number] of ["ORD-9901", "ORD-9902", "ORD-9903", "ORD-9904"].entries()) {
      await historicalOrder(number, `INV-2026-00001${index + 1}`);
    }

    // "Interrupted": the first pass got through two of the four.
    const partial = await backfillInvoices({ limit: 2 });
    expect(partial.issued).toBe(2);

    const resumed = await backfillInvoices();
    // The document IS the record that an order is done, so resuming needs no
    // cursor and nothing to reconcile if the process was killed.
    expect(resumed.issued).toBe(2);
    expect(resumed.skipped).toBe(2);
    expect(await prisma.legalDocument.count()).toBe(4);
  });

  it("ignores an order that never had an invoice number", async () => {
    await historicalOrder("ORD-9950", null);
    const result = await backfillInvoices();
    expect(result.scanned).toBe(0);
    expect(await prisma.legalDocument.count()).toBe(0);
  });
});
