import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder, documentInsufficiency, findInvoiceForOrder } =
  await import("../../src/services/invoice/invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { LEGAL_ADDRESS_KEY, LEGAL_NAME_KEY, VAT_NUMBER_KEY } =
  await import("../../src/services/settings/legal-settings.js");

/**
 * The invoice as a STORED document (M40 T40.2a).
 *
 * The headline property is the first test, and it is the whole milestone in one
 * assertion: change the legal entity, the tax rates, the customer's address and
 * the product's title, then re-read a document issued before any of it and get
 * exactly what it said. Every other test here defends a piece of that.
 */
describe("the invoice document (M40 T40.2a)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  const issue = async (orderId: string, at?: Date) => {
    const order = await findOrderById(orderId);
    if (!order) throw new Error("no order");
    return prisma.$transaction((tx) => issueInvoiceForOrder(tx, order, at ? { at } : {}));
  };

  const standardOrder = () =>
    makeFiscalOrder({
      number: "ORD-1001",
      lines: [
        {
          title: "Nero Tote",
          reference: "NT-01",
          unitPriceMinor: 122_00,
          netMinor: 100_00,
          taxMinor: 22_00,
        },
        {
          title: "Silk Scarf",
          reference: "SS-04",
          unitPriceMinor: 61_00,
          netMinor: 50_00,
          taxMinor: 11_00,
        },
      ],
    });

  // --- AC1: the headline property -------------------------------------------

  it("reproduces exactly what it said after the entity, the rates, the address and the title have all changed", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id);
    expect(issued).not.toBeNull();

    const before = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: issued!.id },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
    });

    // 1. the legal entity moves and renames itself
    for (const [key, value] of [
      [LEGAL_NAME_KEY, "Atelier Nero S.p.A."],
      [VAT_NUMBER_KEY, "IT09999999999"],
      [LEGAL_ADDRESS_KEY, "Piazza Duomo 1"],
    ] as const) {
      await prisma.setting.update({ where: { key }, data: { value } });
    }
    // 2. the order's own money and address are rewritten underneath it
    await prisma.order.update({
      where: { id: order.id },
      data: {
        netCents: 1,
        vatCents: 1,
        totalCents: 2,
        shipTo: { firstName: "Someone", lastName: "Else", city: "Roma", countryCode: "IT" },
      },
    });
    // 3. the product titles are rewritten
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { title: "Renamed", netCents: 1, taxCents: 1 },
    });

    const after = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: issued!.id },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
    });

    expect(after.sellerLegalName).toBe("Atelier Nero S.r.l.");
    expect(after.sellerVatNumber).toBe("IT01234567890");
    expect(after.sellerAddress).toBe("Via della Spiga 12");
    expect(after.buyerName).toBe("Giulia Rossi");
    expect(after.buyerCity).toBe("Milano");
    expect(after.netMinor).toBe(150_00);
    expect(after.taxMinor).toBe(33_00);
    expect(after.grossMinor).toBe(183_00);
    expect(after.lines.map((line) => line.title)).toEqual(["Nero Tote", "Silk Scarf"]);
    // Belt and braces: nothing at all moved.
    expect(after).toEqual(before);
  });

  // --- AC2: no foreign key to a mutable record ------------------------------

  it("carries no foreign key to a mutable record except the order it came from", async () => {
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON kcu.constraint_name = tc.constraint_name
       WHERE tc.table_name = 'legal_documents'
         AND tc.constraint_type = 'FOREIGN KEY'
    `;
    const names = columns.map((c) => c.column_name).sort();

    // `series_id` is numbering configuration, `reverses_document_id` points at
    // another immutable document, and `order_id` is provenance the renderer
    // never reads — asserted directly by AC1 above. What must NEVER appear here
    // is a tax rate, a city, a customer or a product: the precedent stored
    // location IDs and thereby rewrote its own history on every rename.
    expect(names).toEqual(["order_id", "reverses_document_id", "series_id"]);
  });

  // --- AC3: reverse charge --------------------------------------------------

  it("stores the reverse-charge treatment and its note, and keeps them after the rules change", async () => {
    const order = await makeFiscalOrder({
      number: "ORD-1002",
      reverseCharge: true,
      countryCode: "DE",
      lines: [{ title: "Consultancy", unitPriceMinor: 500_00, netMinor: 500_00, taxMinor: 0 }],
      components: [],
    });
    const issued = await issue(order.id);

    const document = await prisma.legalDocument.findUniqueOrThrow({ where: { id: issued!.id } });
    expect(document.reverseCharge).toBe(true);
    expect(document.taxNoteKey).toBe("tax.note.reverse_charge");
    expect(document.taxMinor).toBe(0);
    // Art. 226(4): the customer's VAT id is mandatory when they are liable.
    expect(document.buyerVatNumber).toBe("DE811234567");

    await prisma.order.update({
      where: { id: order.id },
      data: { rulesSnapshot: { version: 1, tax: { treatment: { reverseCharge: false } } } },
    });
    const reread = await prisma.legalDocument.findUniqueOrThrow({ where: { id: issued!.id } });
    expect(reread.reverseCharge).toBe(true);
    expect(reread.taxNoteKey).toBe("tax.note.reverse_charge");
  });

  // --- AC4: multi-component tax ---------------------------------------------

  it("stores every tax component with its label, percent and amount, summing to the tax total", async () => {
    const order = await makeFiscalOrder({
      number: "ORD-1003",
      lines: [{ title: "Boxed set", unitPriceMinor: 120_00, netMinor: 100_00, taxMinor: 20_00 }],
      components: [
        { key: "vat_federal", label: "Federal VAT", percent: 15, amountMinor: 15_00 },
        { key: "vat_regional", label: "Regional VAT", percent: 5, amountMinor: 5_00 },
      ],
    });
    const issued = await issue(order.id);

    const document = await prisma.legalDocument.findUniqueOrThrow({ where: { id: issued!.id } });
    const breakdown = document.taxBreakdown as {
      key: string;
      label: string;
      percent: number;
      amountMinor: number;
    }[];
    expect(breakdown).toHaveLength(2);
    expect(breakdown.map((c) => c.label)).toEqual(["Federal VAT", "Regional VAT"]);
    expect(breakdown.reduce((sum, c) => sum + c.amountMinor, 0)).toBe(document.taxMinor);
  });

  // --- AC5: the arithmetic reconciles ---------------------------------------

  it("keeps net + tax = gross on every line, and the lines sum to the totals", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id);
    const document = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: issued!.id },
      include: { lines: true },
    });

    for (const line of document.lines) {
      expect(line.netMinor + line.taxMinor).toBe(line.grossMinor);
    }
    expect(document.lines.reduce((sum, l) => sum + l.netMinor, 0)).toBe(document.netMinor);
    expect(document.lines.reduce((sum, l) => sum + l.taxMinor, 0)).toBe(document.taxMinor);
  });

  it("refuses a line whose arithmetic does not hold, in the database", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id);
    const line = await prisma.legalDocumentLine.findFirstOrThrow({
      where: { documentId: issued!.id },
    });

    // Not through the service — straight at the table, because a rule that only
    // the service enforces is a rule the next fix-script does not know about.
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_document_lines
           (id, document_id, sort_order, title, quantity, unit, unit_price_minor,
            discount_minor, net_minor, tax_minor, gross_minor, tax_percent_basis, kind)
         VALUES ('bad-line', '${issued!.id}', 9, 'Nonsense', 1, 'piece', 100, 0, 100, 22, 999, 0, 'PHYSICAL')`,
      ),
    ).rejects.toThrow(/legal_document_lines_net_plus_tax_is_gross/);
    expect(line.netMinor + line.taxMinor).toBe(line.grossMinor);
  });

  // --- AC6: every mandatory field is present --------------------------------

  it("issues with every mandatory Art. 226 field present and non-null", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id);
    const document = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: issued!.id },
      include: { lines: true },
    });

    // Field by field, against commerce-decisions.md 12.2. A loop over a list is
    // deliberate: adding a mandatory field to that table and not to this list is
    // the mistake the review will otherwise make invisible.
    const mandatory = {
      "226(1) date of issue": document.issuedAt,
      "226(2) sequential number": document.documentNumber,
      "226(3) supplier VAT id": document.sellerVatNumber,
      "226(5) supplier name": document.sellerLegalName,
      "226(5) supplier address": document.sellerAddress,
      "226(5) customer name": document.buyerName,
      "226(5) customer address": document.buyerAddress,
      "226(8) taxable amount": document.netMinor,
      "226(10) VAT payable": document.taxMinor,
      currency: document.currency,
      "date of supply": document.effectiveAt,
      "posted to the books": document.documentedAt,
    };
    for (const [requirement, value] of Object.entries(mandatory)) {
      expect(value, requirement).not.toBeNull();
      expect(value, requirement).not.toBeUndefined();
    }
    for (const line of document.lines) {
      expect(line.quantity, "226(6) quantity").toBeGreaterThan(0);
      expect(line.unit, "226(6) nature of the goods").toBeTruthy();
      expect(line.title, "226(6) nature of the goods").toBeTruthy();
    }
  });

  // --- AC7: identity --------------------------------------------------------

  it("names its series, number and period, and is unique within them", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id, new Date(Date.UTC(2026, 4, 10)));
    const document = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: issued!.id },
      include: { series: true },
    });

    expect(document.series.key).toBe("invoice");
    expect(document.periodKey).toBe("2026");
    expect(document.number).toBe(1);
    expect(document.documentNumber).toBe("INV-2026-000001");

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_documents
           (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
            documented_at, due_at, payment_term_days, seller_legal_name, currency,
            net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
            tax_breakdown, jurisdictions, reverse_charge, content_hash, hash_version)
         VALUES ('dupe', 'INVOICE', '${document.seriesId}', '2026', 1, 'INV-2026-000001-x',
                 NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', 0, 0, 0, 0, 0,
                 '[]'::jsonb, '[]'::jsonb, false, 'x', 1)`,
      ),
    ).rejects.toThrow();
  });

  // --- the kind discriminator, enforced (T40.3a AC8) ------------------------

  it("refuses an INVOICE that claims to reverse something, in the database", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id);
    const series = (await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "invoice" } }))
      .id;

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_documents
           (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
            documented_at, due_at, payment_term_days, seller_legal_name, currency,
            net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
            tax_breakdown, jurisdictions, reverse_charge, reverses_document_id,
            content_hash, hash_version)
         VALUES ('bad-invoice', 'INVOICE', '${series}', '2026', 900, 'INV-2026-000900',
                 NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', 0, 0, 0, 0, 0,
                 '[]'::jsonb, '[]'::jsonb, false, '${issued!.id}', 'x', 1)`,
      ),
    ).rejects.toThrow(/legal_documents_reversal_matches_kind/);
  });

  it("refuses a CREDIT_NOTE that reverses nothing, in the database", async () => {
    const series = (
      await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "credit_note" } })
    ).id;

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_documents
           (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
            documented_at, due_at, payment_term_days, seller_legal_name, currency,
            net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
            tax_breakdown, jurisdictions, reverse_charge, content_hash, hash_version)
         VALUES ('orphan-note', 'CREDIT_NOTE', '${series}', '2026', 1, 'CN-2026-000001',
                 NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', 0, 0, 0, 0, 0,
                 '[]'::jsonb, '[]'::jsonb, false, 'x', 1)`,
      ),
    ).rejects.toThrow(/legal_documents_reversal_matches_kind/);
  });

  // --- idempotency (T40.2b AC1), enforced by the database -------------------

  it("issues exactly one invoice per order however many times it is replayed", async () => {
    const order = await standardOrder();
    const first = await issue(order.id);
    const second = await issue(order.id);
    const third = await issue(order.id);

    expect(second!.id).toBe(first!.id);
    expect(third!.id).toBe(first!.id);
    expect(await prisma.legalDocument.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("refuses a second invoice for one order at the database, not only in the service", async () => {
    const order = await standardOrder();
    const issued = await issue(order.id);
    const document = await prisma.legalDocument.findUniqueOrThrow({ where: { id: issued!.id } });

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_documents
           (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
            documented_at, due_at, payment_term_days, seller_legal_name, currency,
            net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
            tax_breakdown, jurisdictions, reverse_charge, order_id, content_hash, hash_version)
         VALUES ('second-invoice', 'INVOICE', '${document.seriesId}', '2026', 800, 'INV-2026-000800',
                 NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', 0, 0, 0, 0, 0,
                 '[]'::jsonb, '[]'::jsonb, false, '${order.id}', 'x', 1)`,
      ),
    ).rejects.toThrow(/legal_documents_one_invoice_per_order/);
  });

  // --- the insufficiency check (T40.2d AC2/AC5) -----------------------------

  it("reports a pre-T29.14 order as insufficient rather than inventing its figures", async () => {
    const order = await standardOrder();
    // What an order placed before M29 T29.14 actually looks like: the schema
    // comment says the line splits are null by design on those.
    await prisma.orderLine.updateMany({
      where: { orderId: order.id },
      data: { netCents: null, taxCents: null },
    });
    await prisma.order.update({ where: { id: order.id }, data: { rulesSnapshot: {} } });

    const reloaded = await findOrderById(order.id);
    const report = documentInsufficiency(reloaded!);
    expect(report).not.toBeNull();
    expect(report!.missing).toContain("rulesSnapshot");
    expect(report!.missing.filter((f) => f.endsWith(".netCents"))).toHaveLength(2);

    await expect(issue(order.id)).rejects.toMatchObject({
      messageKey: "invoice.snapshot_insufficient",
    });
    expect(await prisma.legalDocument.count()).toBe(0);
  });

  it("finds no insufficiency in a complete order", async () => {
    const order = await standardOrder();
    expect(documentInsufficiency(order)).toBeNull();
  });

  // --- reading it back ------------------------------------------------------

  it("returns the stored invoice for an order, with its lines in print order", async () => {
    const order = await standardOrder();
    await issue(order.id);

    const document = await findInvoiceForOrder(order.id);
    expect(document).not.toBeNull();
    expect(document!.lines.map((l) => l.sortOrder)).toEqual([0, 1]);
    expect(document!.lines.map((l) => l.title)).toEqual(["Nero Tote", "Silk Scarf"]);
  });

  it("stamps the three dates distinctly, and defaults the due date to the issue date", async () => {
    const at = new Date(Date.UTC(2026, 5, 20, 9, 30));
    const order = await makeFiscalOrder({
      number: "ORD-1004",
      effectiveAt: new Date(Date.UTC(2026, 4, 31)),
      lines: [{ title: "Piece", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const issued = await issue(order.id, at);
    const document = await prisma.legalDocument.findUniqueOrThrow({ where: { id: issued!.id } });

    expect(document.issuedAt.toISOString()).toBe(at.toISOString());
    // The supply happened in May and the document was issued in June — the case
    // Art. 226(7) exists for, and the case a report that buckets by issue date
    // gets wrong.
    expect(document.effectiveAt.toISOString()).toBe(new Date(Date.UTC(2026, 4, 31)).toISOString());
    expect(document.documentedAt.toISOString()).toBe(at.toISOString());
    // Immediate terms: unchanged from today's behaviour (T40.2f AC2).
    expect(document.dueAt.toISOString()).toBe(at.toISOString());
    expect(document.paymentTermDays).toBe(0);
  });
});
