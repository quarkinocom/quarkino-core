import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { verifyDocuments, canonicalTextFor } =
  await import("../../src/services/invoice/integrity.service.js");
const { hashDocument, hashFieldSet, CURRENT_HASH_VERSION } =
  await import("../../src/services/invoice/document-hash.js");
const { auditSeriesPeriod, seriesPeriods } =
  await import("../../src/services/numbering/numbering-audit.js");
const { voidNumber } = await import("../../src/services/numbering/numbering.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");

/**
 * Immutability, the content hash and the numbering audit (M40 T40.2c, T40.4b).
 *
 * The load-bearing tests here go at the DATABASE with raw SQL. A test that only
 * calls the service proves nothing about the migration script somebody will
 * eventually write at speed, which is the exact failure the precedent shows —
 * its invoices were ordinary writable rows with an `updated_at` for six years.
 */
describe("fiscal document immutability (M40 T40.2c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function issued(number = "ORD-2001") {
    const order = await makeFiscalOrder({
      number,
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
    const reloaded = await findOrderById(order.id);
    const document = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
    return document!;
  }

  // --- AC1 / AC2: refused at the database, not only in the service ----------

  it("refuses an UPDATE through a direct database write", async () => {
    const document = await issued();

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE legal_documents SET net_minor = 1 WHERE id = '${document.id}'`,
      ),
    ).rejects.toThrow(/immutable once issued/);

    const after = await prisma.legalDocument.findUniqueOrThrow({ where: { id: document.id } });
    expect(after.netMinor).toBe(100_00);
  });

  it("refuses a DELETE through a direct database write", async () => {
    const document = await issued();

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM legal_documents WHERE id = '${document.id}'`),
    ).rejects.toThrow(/immutable once issued/);

    expect(await prisma.legalDocument.count({ where: { id: document.id } })).toBe(1);
  });

  it("refuses an UPDATE and a DELETE on the lines too", async () => {
    const document = await issued();
    const line = await prisma.legalDocumentLine.findFirstOrThrow({
      where: { documentId: document.id },
    });

    // Leaving the lines writable would make the document's immutability
    // decorative: the totals would stand while their justification moved.
    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE legal_document_lines SET title = 'Something else' WHERE id = '${line.id}'`,
      ),
    ).rejects.toThrow(/immutable once issued/);
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM legal_document_lines WHERE id = '${line.id}'`),
    ).rejects.toThrow(/immutable once issued/);
  });

  it("refuses the update through the ORM as well", async () => {
    const document = await issued();
    await expect(
      prisma.legalDocument.update({ where: { id: document.id }, data: { netMinor: 5 } }),
    ).rejects.toThrow(/immutable once issued/);
  });

  // --- AC3: a modified document is detected --------------------------------

  it("detects a document whose content no longer matches its digest", async () => {
    const document = await issued();
    expect((await verifyDocuments()).ok).toBe(true);

    // The tamper has to go around the trigger, which is exactly the scenario
    // the hash exists for: prevention and evidence are two different controls.
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_documents DISABLE TRIGGER USER`);
    await prisma.$executeRawUnsafe(
      `UPDATE legal_documents SET buyer_name = 'Someone Else' WHERE id = '${document.id}'`,
    );
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_documents ENABLE TRIGGER USER`);

    const result = await verifyDocuments();
    expect(result.ok).toBe(false);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.documentNumber).toBe(document.documentNumber);
    expect(result.failed[0]?.computedHash).not.toBe(result.failed[0]?.storedHash);
  });

  it("detects a tampered LINE, not only a tampered header", async () => {
    const document = await issued();

    await prisma.$executeRawUnsafe(`ALTER TABLE legal_document_lines DISABLE TRIGGER USER`);
    await prisma.$executeRawUnsafe(
      `UPDATE legal_document_lines SET title = 'Cheaper thing' WHERE document_id = '${document.id}'`,
    );
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_document_lines ENABLE TRIGGER USER`);

    const result = await verifyDocuments();
    expect(result.ok).toBe(false);
    expect(result.failed[0]?.documentNumber).toBe(document.documentNumber);
  });

  // --- AC4: reproducible across processes -----------------------------------

  it("hashes the same document identically twice, whatever the key order", async () => {
    const fields = {
      kind: "INVOICE",
      documentNumber: "INV-2026-000001",
      netMinor: 100_00,
      taxBreakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 22_00 }],
      jurisdictions: [{ countryCode: "IT", zoneKey: "it", components: [] }],
    };
    // The same document built with its keys inserted in a different order —
    // which is what happens when one process builds it and another reads it
    // back. `JSON.stringify` preserves insertion order, so this is a real risk
    // and not a hypothetical one.
    const shuffled = {
      jurisdictions: [{ components: [], zoneKey: "it", countryCode: "IT" }],
      taxBreakdown: [{ amountMinor: 22_00, percent: 22, label: "VAT", key: "vat" }],
      netMinor: 100_00,
      documentNumber: "INV-2026-000001",
      kind: "INVOICE",
    };
    expect(hashDocument(shuffled, [])).toBe(hashDocument(fields, []));
  });

  it("hashes lines in their declared order, not the order they were handed over", async () => {
    const a = { sortOrder: 0, title: "First", netMinor: 1 };
    const b = { sortOrder: 1, title: "Second", netMinor: 2 };
    expect(hashDocument({}, [a, b])).toBe(hashDocument({}, [b, a]));
  });

  it("changes the digest when any covered field changes", async () => {
    const base = { documentNumber: "INV-2026-000001", netMinor: 100_00 };
    expect(hashDocument({ ...base, netMinor: 100_01 }, [])).not.toBe(hashDocument(base, []));
  });

  // --- AC5: a later column does not invalidate the archive ------------------

  it("keeps verifying after a column outside the declared list is added", async () => {
    const document = await issued();
    expect((await verifyDocuments()).ok).toBe(true);

    // The documented rule, exercised: the digest covers a DECLARED field list,
    // so a column added later is simply not in it. A hash over `SELECT *` would
    // fail every historical document here, and there would then be no way to
    // tell a schema change from tampering.
    await prisma.$executeRawUnsafe(
      `ALTER TABLE legal_documents ADD COLUMN "a_later_addition" TEXT`,
    );
    try {
      expect((await verifyDocuments()).ok).toBe(true);
      const stored = await prisma.legalDocument.findUniqueOrThrow({ where: { id: document.id } });
      expect(stored.hashVersion).toBe(CURRENT_HASH_VERSION);
    } finally {
      await prisma.$executeRawUnsafe(`ALTER TABLE legal_documents DROP COLUMN "a_later_addition"`);
    }
  });

  it("pins version 1's field list, so nobody edits it by accident", () => {
    // Changing v1 invalidates every document ever issued under it. Covering a
    // new field means declaring v2; this test is what makes that a decision
    // rather than a diff nobody noticed.
    const set = hashFieldSet(1);
    expect(set.document).toHaveLength(39);
    expect(set.line).toHaveLength(14);
    expect(set.document.slice(0, 4)).toEqual(["kind", "documentNumber", "periodKey", "number"]);
    // Row metadata is deliberately outside it: a document restored from a
    // backup must still verify.
    expect(set.document).not.toContain("id");
    expect(set.document).not.toContain("createdAt");
    expect(set.document).not.toContain("contentHash");
  });

  it("pins version 2 as version 1 and the buyer's phone (#68)", () => {
    expect(hashFieldSet(2)).toEqual({
      document: [...hashFieldSet(1).document, "buyerPhone"],
      line: hashFieldSet(1).line,
    });
    // A document sealed under 1 is read under 1: the new column is not in its digest.
    const sealed = { documentNumber: "INV-2026-000001", buyerPhone: null };
    expect(hashDocument({ ...sealed, buyerPhone: "+15550100001" }, [], 1)).toBe(
      hashDocument(sealed, [], 1),
    );
    expect(hashDocument({ ...sealed, buyerPhone: "+15550100001" }, [], 2)).not.toBe(
      hashDocument(sealed, [], 2),
    );
  });

  it("shows its work, so an auditor can recompute by hand", async () => {
    const document = await issued();
    const text = await canonicalTextFor(document.id);
    expect(text?.startsWith(`v${CURRENT_HASH_VERSION}\n`)).toBe(true);
    expect(text).toContain(`documentNumber=${document.documentNumber}`);
    expect(text).toContain("line.0");
    // The text IS the hash input, not a rendering of it.
    const stored = await prisma.legalDocument.findUniqueOrThrow({ where: { id: document.id } });
    expect(text).toBeTruthy();
    expect(stored.contentHash).toHaveLength(64);
  });

  it("verifies a slice of the archive within its bound", async () => {
    for (const n of ["ORD-2101", "ORD-2102", "ORD-2103"]) await issued(n);
    const result = await verifyDocuments({ pageSize: 2 });
    expect(result.checked).toBe(3);
    expect(result.ok).toBe(true);
  });
});

describe("the numbering audit (M40 T40.4b)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function issueAt(number: string, at: Date) {
    const order = await makeFiscalOrder({
      number,
      paidAt: at,
      lines: [{ title: "Piece", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const reloaded = await findOrderById(order.id);
    return prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!, { at }));
  }

  // --- AC2: every number accounted for --------------------------------------

  it("accounts for every number in an unbroken series", async () => {
    const at = new Date(Date.UTC(2026, 3, 2));
    await issueAt("ORD-3001", at);
    await issueAt("ORD-3002", at);
    await issueAt("ORD-3003", at);

    const result = await auditSeriesPeriod("invoice", "2026");
    expect(result).toMatchObject({ first: 1, last: 3, issued: 3, voided: 0, ok: true });
    expect(result.unaccounted).toEqual([]);
  });

  it("counts a voided number as accounted for", async () => {
    const at = new Date(Date.UTC(2026, 3, 2));
    await issueAt("ORD-3101", at);
    await issueAt("ORD-3102", at);
    await voidNumber({
      seriesKey: "invoice",
      periodKey: "2026",
      number: 3,
      reason: "document withdrawn after issue",
    });

    const result = await auditSeriesPeriod("invoice", "2026");
    expect(result).toMatchObject({ issued: 2, voided: 1, ok: true });
    expect(result.unaccounted).toEqual([]);
  });

  // --- AC3: an injected hole is found ---------------------------------------

  it("reports a deliberately injected unaccounted number", async () => {
    const at = new Date(Date.UTC(2026, 3, 2));
    await issueAt("ORD-3201", at);
    const second = await issueAt("ORD-3202", at);
    await issueAt("ORD-3203", at);

    // Remove the middle document behind the trigger's back — which is exactly
    // what "a number nobody can explain" looks like from the audit's side.
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_document_lines DISABLE TRIGGER USER`);
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_documents DISABLE TRIGGER USER`);
    await prisma.$executeRawUnsafe(
      `DELETE FROM legal_document_lines WHERE document_id = '${second!.id}'`,
    );
    await prisma.$executeRawUnsafe(`DELETE FROM legal_documents WHERE id = '${second!.id}'`);
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_documents ENABLE TRIGGER USER`);
    await prisma.$executeRawUnsafe(`ALTER TABLE legal_document_lines ENABLE TRIGGER USER`);

    const result = await auditSeriesPeriod("invoice", "2026");
    expect(result.ok).toBe(false);
    expect(result.unaccounted).toEqual([2]);
  });

  // --- AC4: periods are audited independently -------------------------------

  it("audits each period of a yearly-reset series on its own", async () => {
    await issueAt("ORD-3301", new Date(Date.UTC(2026, 11, 20)));
    await issueAt("ORD-3302", new Date(Date.UTC(2027, 0, 8)));
    await issueAt("ORD-3303", new Date(Date.UTC(2027, 0, 9)));

    expect(await seriesPeriods("invoice")).toEqual(["2026", "2027"]);

    const twentySix = await auditSeriesPeriod("invoice", "2026");
    const twentySeven = await auditSeriesPeriod("invoice", "2027");

    // Both start at 1. Walking the two together would report 2027 as one
    // enormous gap — the mistake a naive audit makes every January.
    expect(twentySix).toMatchObject({ first: 1, last: 1, ok: true });
    expect(twentySeven).toMatchObject({ first: 1, last: 2, ok: true });
  });

  it("reports an empty period as accounted for rather than as a hole", async () => {
    const result = await auditSeriesPeriod("invoice", "2029");
    expect(result).toMatchObject({ issued: 0, voided: 0, ok: true });
    expect(result.unaccounted).toEqual([]);
  });

  it("starts from the first number actually used, not from 1", async () => {
    // A series migrated from history legitimately starts partway up (T40.4c).
    // Reporting every number below its first document as missing would bury the
    // real finding under a thousand false ones.
    await prisma.numberingSeries.update({
      where: { key: "invoice" },
      data: { periodKey: "2026", currentValue: 500 },
    });
    await issueAt("ORD-3401", new Date(Date.UTC(2026, 3, 2)));

    const result = await auditSeriesPeriod("invoice", "2026");
    expect(result).toMatchObject({ first: 501, last: 501, ok: true });
  });

  it("refuses to audit a series nobody declared", async () => {
    await expect(auditSeriesPeriod("no_such_series", "2026")).rejects.toMatchObject({
      messageKey: "numbering.series_not_found",
    });
  });
});
