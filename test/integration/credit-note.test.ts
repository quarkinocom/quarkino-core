import { beforeEach, describe, expect, it } from "vitest";

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { CURRENT_HASH_VERSION } = await import("../../src/services/invoice/document-hash.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { issueCreditNote, remainingCreditable, listCreditNotes } =
  await import("../../src/services/invoice/credit-note.service.js");
const { verifyDocuments } = await import("../../src/services/invoice/integrity.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");

/**
 * The credit note as a document (M40 T40.3a, T40.3c).
 *
 * It is the same table with `kind = CREDIT_NOTE` (D40.1), which is the whole
 * argument: it inherits the numbering, the immutability triggers and the content
 * hash rather than getting a second implementation of each. The immutability
 * test below deliberately REUSES the invoice's assertion with a credit-note
 * fixture — if it needed a different test, the rule had been implemented twice.
 */
describe("the credit note (M40 T40.3a)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function invoiced(
    number = "ORD-7001",
    overrides: Parameters<typeof makeFiscalOrder>[0] | null = null,
  ) {
    const order = await makeFiscalOrder(
      overrides ?? {
        number,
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
      },
    );
    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
    return { order, invoiceId: invoice!.id };
  }

  const credit = (invoiceId: string, input: Record<string, unknown>) =>
    prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        refundReference: "re_default",
        ...input,
      } as Parameters<typeof issueCreditNote>[1]),
    );

  // --- AC1: it names its parent, and each line names the line it reverses ----

  it("names its parent invoice, and each line the invoice line it reverses", async () => {
    const { invoiceId } = await invoiced();
    const note = await credit(invoiceId, {
      selection: { by: "amount", grossMinor: 61_00 },
      refundReference: "re_001",
    });

    const stored = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: note.id },
      include: { lines: { orderBy: { sortOrder: "asc" } } },
    });
    expect(stored.kind).toBe("CREDIT_NOTE");
    expect(stored.reversesDocumentId).toBe(invoiceId);

    const invoiceLineIds = (
      await prisma.legalDocumentLine.findMany({ where: { documentId: invoiceId } })
    ).map((line) => line.id);
    for (const line of stored.lines) {
      expect(line.reversesLineId).not.toBeNull();
      expect(invoiceLineIds).toContain(line.reversesLineId);
    }
  });

  // --- AC2: the SAME immutability rule, asserted the same way ---------------

  it("is immutable at the database level, exactly as an invoice is", async () => {
    const { invoiceId } = await invoiced();
    const note = await credit(invoiceId, {
      selection: { by: "remainder" },
      refundReference: "re_002",
    });

    await expect(
      prisma.$executeRawUnsafe(`UPDATE legal_documents SET net_minor = 1 WHERE id = '${note.id}'`),
    ).rejects.toThrow(/immutable once issued/);
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM legal_documents WHERE id = '${note.id}'`),
    ).rejects.toThrow(/immutable once issued/);
  });

  it("is hashed exactly as an invoice is, and verifies", async () => {
    const { invoiceId } = await invoiced();
    const note = await credit(invoiceId, {
      selection: { by: "amount", grossMinor: 40_67 },
      refundReference: "re_003",
    });

    const stored = await prisma.legalDocument.findUniqueOrThrow({ where: { id: note.id } });
    expect(stored.contentHash).toHaveLength(64);
    expect(stored.hashVersion).toBe(CURRENT_HASH_VERSION);
    // The same verification pass covers both kinds — one implementation.
    const result = await verifyDocuments();
    expect(result.ok).toBe(true);
    expect(result.checked).toBe(2);
  });

  // --- AC3: a full credit equals its parent exactly -------------------------

  it("equals the parent invoice exactly when the whole thing is credited", async () => {
    const { invoiceId } = await invoiced();
    const invoice = await prisma.legalDocument.findUniqueOrThrow({ where: { id: invoiceId } });
    const note = await credit(invoiceId, {
      selection: { by: "remainder" },
      refundReference: "re_004",
    });

    expect(note.grossMinor).toBe(invoice.grossMinor);
    expect(note.netMinor).toBe(invoice.netMinor);
    expect(note.taxMinor).toBe(invoice.taxMinor);
  });

  // --- AC5: its own series, and unique within it -----------------------------

  it("draws its number from the credit-note series, separate from the invoice one", async () => {
    const { invoiceId } = await invoiced();
    const note = await credit(invoiceId, {
      selection: { by: "amount", grossMinor: 10_00 },
      refundReference: "re_005",
    });

    const stored = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: note.id },
      include: { series: true },
    });
    expect(stored.series.key).toBe("credit_note");
    expect(stored.documentNumber).toMatch(/^CN-\d{4}-000001$/);

    // The invoice series is untouched: a shared series would make this note
    // consume an invoice number, and where that is not permitted the resulting
    // gap cannot be repaired (D40.2).
    const invoiceSeries = await prisma.numberingSeries.findUniqueOrThrow({
      where: { key: "invoice" },
    });
    expect(invoiceSeries.currentValue).toBe(1);
  });

  // --- the treatment travels with the document ------------------------------

  it("carries the parent's reverse-charge treatment and statutory note", async () => {
    const { invoiceId } = await invoiced("ORD-7101", {
      number: "ORD-7101",
      reverseCharge: true,
      countryCode: "DE",
      components: [],
      lines: [{ title: "Consultancy", unitPriceMinor: 500_00, netMinor: 500_00, taxMinor: 0 }],
    });
    const note = await credit(invoiceId, {
      selection: { by: "amount", grossMinor: 250_00 },
      refundReference: "re_006",
    });

    const stored = await prisma.legalDocument.findUniqueOrThrow({ where: { id: note.id } });
    expect(stored.reverseCharge).toBe(true);
    expect(stored.taxNoteKey).toBe("tax.note.reverse_charge");
    expect(stored.taxMinor).toBe(0);
    expect(stored.netMinor).toBe(250_00);
  });

  it("names the same two parties the invoice named, even after the seller moves", async () => {
    const { invoiceId } = await invoiced();
    await prisma.setting.update({
      where: { key: "legal_name" },
      data: { value: "Somebody Else S.p.A." },
    });
    const note = await credit(invoiceId, {
      selection: { by: "amount", grossMinor: 10_00 },
      refundReference: "re_007",
    });

    const stored = await prisma.legalDocument.findUniqueOrThrow({ where: { id: note.id } });
    // Copied from the parent rather than re-read. A note amending an invoice
    // must name the parties that invoice named.
    expect(stored.sellerLegalName).toBe("Atelier Nero S.r.l.");
    expect(stored.buyerName).toBe("Giulia Rossi");
  });

  it("belongs to its OWN issue period, not its parent's", async () => {
    const { invoiceId } = await invoiced();
    const note = await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 10_00 },
        refundReference: "re_008",
        at: new Date(Date.UTC(2027, 1, 3)),
      }),
    );

    const stored = await prisma.legalDocument.findUniqueOrThrow({ where: { id: note.id } });
    // The correct fiscal treatment, and the one a naive implementation gets
    // wrong by inheriting the parent's date — which silently restates a closed
    // period (T40.3d AC2).
    expect(stored.periodKey).toBe("2027");
    expect(stored.effectiveAt.getUTCFullYear()).toBe(2027);
    const invoice = await prisma.legalDocument.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(invoice.periodKey).toBe("2026");
  });

  // --- crediting specific lines ---------------------------------------------

  it("credits exactly the line an operator names", async () => {
    const { invoiceId } = await invoiced();
    const lines = await prisma.legalDocumentLine.findMany({
      where: { documentId: invoiceId },
      orderBy: { sortOrder: "asc" },
    });
    const note = await credit(invoiceId, {
      selection: { by: "lines", lines: [{ lineId: lines[1]!.id }] },
      refundReference: "re_009",
    });

    expect(note.grossMinor).toBe(61_00);
    const stored = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: note.id },
      include: { lines: true },
    });
    expect(stored.lines).toHaveLength(1);
    expect(stored.lines[0]!.title).toBe("Silk Scarf");
    // Credited in full, so the quantity is meaningful and carried.
    expect(stored.lines[0]!.quantity).toBe(1);
  });

  it("carries no quantity on a partially credited line", async () => {
    const { invoiceId } = await invoiced();
    const note = await credit(invoiceId, {
      selection: { by: "amount", grossMinor: 30_00 },
      refundReference: "re_010",
    });
    const stored = await prisma.legalDocument.findUniqueOrThrow({
      where: { id: note.id },
      include: { lines: true },
    });
    // Putting "1" on a note crediting a third of a line would claim a whole
    // piece came back. The amount is the credit; the quantity is only
    // meaningful when the line is credited in full.
    expect(stored.lines.every((line) => line.quantity === 0)).toBe(true);
  });
});

describe("bounding credits against the invoice (M40 T40.3c)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
  });

  async function invoiced(number = "ORD-8001") {
    const order = await makeFiscalOrder({
      number,
      lines: [{ title: "Nero Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const reloaded = await findOrderById(order.id);
    const invoice = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
    return invoice!.id;
  }

  // --- AC3: refused with a keyed error before any money moves ---------------

  it("refuses a credit against a fully credited invoice, with a keyed error", async () => {
    const invoiceId = await invoiced();
    await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "remainder" },
        refundReference: "re_full",
      }),
    );
    expect(await remainingCreditable(invoiceId)).toBe(0);

    await expect(
      prisma.$transaction((tx) =>
        issueCreditNote(tx, {
          invoiceId,
          selection: { by: "amount", grossMinor: 1 },
          refundReference: "re_more",
        }),
      ),
    ).rejects.toMatchObject({ messageKey: "invoice.nothing_left_to_credit" });
  });

  it("reports what is still creditable", async () => {
    const invoiceId = await invoiced();
    expect(await remainingCreditable(invoiceId)).toBe(122_00);
    await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 22_00 },
        refundReference: "re_part",
      }),
    );
    expect(await remainingCreditable(invoiceId)).toBe(100_00);
  });

  // --- AC2: the bound holds under genuine concurrency -----------------------

  /**
   * Resolves once some session in THIS worker's database is waiting on a lock.
   *
   * The suite shards one database per worker, so the only contention here is the
   * contention the test created. Polling an observable server-side fact is what
   * makes the ordering real — a `setTimeout` would pass on an idle machine and
   * prove nothing on a loaded one.
   */
  async function waitForABlockedSession(): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const [row] = await prisma.$queryRaw<{ blocked: number }[]>`
        SELECT count(*)::int AS blocked
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND cardinality(pg_blocking_pids(pid)) > 0
      `;
      if ((row?.blocked ?? 0) > 0) return;
      await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error("no session ever blocked — the barrier did not order anything");
  }

  const creditOf =
    (invoiceId: string, grossMinor: number, reference: string) =>
    (tx: Parameters<typeof issueCreditNote>[0]) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor },
        refundReference: reference,
      });

  // Two interleavings, both forced, because `Promise.allSettled` over two
  // transactions does NOT guarantee they overlap — and a test that asserts one
  // interleaving's outcome passes or fails on connection-pool timing rather
  // than on the property it claims to prove. This suite learned that the
  // expensive way: the version below asserted "exactly one succeeds" and was
  // green locally because the two happened to serialise, where the second
  // credit was silently CLAMPED to the remainder rather than refused.

  it("refuses the second credit when it overlaps and reads a stale total", async () => {
    const invoiceId = await invoiced();

    // A issues and then HOLDS its transaction open. B therefore reads the same
    // "nothing credited yet" that A read — the stale read an application check
    // cannot catch, and the reason the bound has to be in the database.
    let announce: () => void = () => {};
    const aHasIssued = new Promise<void>((resolve) => (announce = resolve));
    let release: () => void = () => {};
    const aMayCommit = new Promise<void>((resolve) => (release = resolve));

    const a = prisma.$transaction(async (tx) => {
      const note = await creditOf(invoiceId, 80_00, "re_a")(tx);
      announce();
      await aMayCommit;
      return note;
    });
    await aHasIssued;

    const b = prisma.$transaction(creditOf(invoiceId, 80_00, "re_b"));
    // The second half of the barrier, and the half that is easy to leave out:
    // starting B does not mean it has REACHED the invoice row. Wait for
    // Postgres itself to report a session blocked on a lock.
    await waitForABlockedSession();
    release();

    const results = await Promise.allSettled([a, b]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    // Refused by the TRIGGER, which is the whole point: B's own arithmetic said
    // there was room, because it read the total before A committed.
    const rejection = results.find((r) => r.status === "rejected");
    expect(String((rejection as PromiseRejectedResult).reason)).toMatch(
      /exceeding the invoice total/,
    );

    const notes = await listCreditNotes(invoiceId);
    expect(notes.reduce((sum, note) => sum + note.grossMinor, 0)).toBe(80_00);
  });

  it("blocks a concurrent credit at the INVOICE row, with no help from the numbering series", async () => {
    const invoiceId = await invoiced();
    const series = (
      await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "credit_note" } })
    ).id;

    // Straight at the table, bypassing the service — and therefore bypassing
    // `allocateNumber`, whose own row lock on the series serialises every credit
    // note issued through the normal path. That lock MASKS this one: the test
    // above passes with the trigger's `FOR UPDATE` removed, because the series
    // lock happens to order the two transactions anyway.
    //
    // So this is the only test that actually exercises the invoice lock. It is
    // also the case the lock genuinely exists for: anything that inserts a
    // credit note without drawing a number — a fix script, a future path, an
    // import — has nothing else standing between it and a double credit.
    const insert = (id: string, number: number, gross: number) => `
      INSERT INTO legal_documents
        (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
         documented_at, due_at, payment_term_days, seller_legal_name, currency,
         net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
         tax_breakdown, jurisdictions, reverse_charge, reverses_document_id,
         content_hash, hash_version)
      VALUES ('${id}', 'CREDIT_NOTE', '${series}', '2026', ${number}, 'CN-2026-${number}',
              NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', ${gross}, 0, ${gross}, 0, 0,
              '[]'::jsonb, '[]'::jsonb, false, '${invoiceId}', 'x', 1)`;

    let announce: () => void = () => {};
    const aHasInserted = new Promise<void>((resolve) => (announce = resolve));
    let release: () => void = () => {};
    const aMayCommit = new Promise<void>((resolve) => (release = resolve));

    const a = prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(insert("cn-a", 901, 80_00));
        announce();
        await aMayCommit;
      },
      { timeout: 20_000 },
    );
    await aHasInserted;

    const b = prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(insert("cn-b", 902, 80_00));
    });
    await waitForABlockedSession();
    release();

    const results = await Promise.allSettled([a, b]);
    // B's own arithmetic saw nothing credited — A had not committed. Only the
    // row lock makes it re-read after A commits and refuse.
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    const notes = await listCreditNotes(invoiceId);
    expect(notes.reduce((sum, note) => sum + note.grossMinor, 0)).toBe(80_00);
  });

  it("refuses the second credit when it runs after the first and reads a fresh total", async () => {
    const invoiceId = await invoiced();

    await prisma.$transaction(creditOf(invoiceId, 80_00, "re_a"));
    // B now reads a TRUE remaining of €42.00 and is asked for €80.00. It must
    // be refused with a keyed error rather than quietly given €42.00 (AC3): a
    // caller who asks to return €80 and is silently given €42 believes €80 went
    // back, and the books and the customer then disagree about a figure nobody
    // chose. This is the interleaving CI hit, and the clamp is the defect it
    // exposed.
    await expect(prisma.$transaction(creditOf(invoiceId, 80_00, "re_b"))).rejects.toMatchObject({
      messageKey: "invoice.credit_exceeds_invoice",
      messageParams: { remaining: "4200" },
    });

    const notes = await listCreditNotes(invoiceId);
    expect(notes.reduce((sum, note) => sum + note.grossMinor, 0)).toBe(80_00);
  });

  it("still lets a caller take exactly what is left, by amount or by remainder", async () => {
    const invoiceId = await invoiced();
    await prisma.$transaction(creditOf(invoiceId, 80_00, "re_a"));

    // Refusing an over-credit must not refuse a legitimate final one.
    await prisma.$transaction(creditOf(invoiceId, 42_00, "re_b"));
    expect(await remainingCreditable(invoiceId)).toBe(0);
  });

  it("never refuses a `remainder` credit, however much is left", async () => {
    const invoiceId = await invoiced();
    await prisma.$transaction(creditOf(invoiceId, 80_00, "re_a"));

    // "Whatever is left" cannot exceed what is left, so it is exempt from the
    // refusal above by construction rather than by a special case in the check.
    const note = await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "remainder" },
        refundReference: "re_rest",
      }),
    );
    expect(note.grossMinor).toBe(42_00);
    expect(await remainingCreditable(invoiceId)).toBe(0);
  });

  it("refuses an over-credit through a direct database write", async () => {
    const invoiceId = await invoiced();
    const series = (
      await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "credit_note" } })
    ).id;

    // Straight at the table: a bound the service owns is a bound the next
    // fix-script does not know about.
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_documents
           (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
            documented_at, due_at, payment_term_days, seller_legal_name, currency,
            net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
            tax_breakdown, jurisdictions, reverse_charge, reverses_document_id,
            content_hash, hash_version)
         VALUES ('over-credit', 'CREDIT_NOTE', '${series}', '2026', 900, 'CN-2026-000900',
                 NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', 20000, 0, 20000, 0, 0,
                 '[]'::jsonb, '[]'::jsonb, false, '${invoiceId}', 'x', 1)`,
      ),
    ).rejects.toThrow(/exceeding the invoice total/);
  });

  // --- AC4: one note per refund, however many replays -----------------------

  it("issues one note per refund however many times the effect is replayed", async () => {
    const invoiceId = await invoiced();
    const first = await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 30_00 },
        refundReference: "re_replayed",
      }),
    );
    const second = await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 30_00 },
        refundReference: "re_replayed",
      }),
    );

    expect(second.id).toBe(first.id);
    expect(second.alreadyIssued).toBe(true);
    expect(await listCreditNotes(invoiceId)).toHaveLength(1);
  });

  it("refuses a second note for one refund at the database, not only in the service", async () => {
    const invoiceId = await invoiced();
    await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 10_00 },
        refundReference: "re_dupe",
      }),
    );
    const series = (
      await prisma.numberingSeries.findUniqueOrThrow({ where: { key: "credit_note" } })
    ).id;

    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO legal_documents
           (id, kind, series_id, period_key, number, document_number, issued_at, effective_at,
            documented_at, due_at, payment_term_days, seller_legal_name, currency,
            net_minor, tax_minor, gross_minor, discount_minor, shipping_minor,
            tax_breakdown, jurisdictions, reverse_charge, reverses_document_id,
            payment_reference, content_hash, hash_version)
         VALUES ('dupe-note', 'CREDIT_NOTE', '${series}', '2026', 901, 'CN-2026-000901',
                 NOW(), NOW(), NOW(), NOW(), 0, 'x', 'EUR', 1000, 0, 1000, 0, 0,
                 '[]'::jsonb, '[]'::jsonb, false, '${invoiceId}', 're_dupe', 'x', 1)`,
      ),
    ).rejects.toThrow(/legal_documents_one_note_per_refund/);
  });

  it("requires the refund reference that makes a replay identifiable", async () => {
    const invoiceId = await invoiced();
    await expect(
      prisma.$transaction((tx) =>
        issueCreditNote(tx, {
          invoiceId,
          selection: { by: "amount", grossMinor: 10_00 },
          refundReference: "   ",
        }),
      ),
    ).rejects.toMatchObject({
      details: { fields: { refundReference: "invoice.credit_reference_required" } },
    });
  });

  it("treats two different refunds of the same amount as two notes", async () => {
    const invoiceId = await invoiced();
    for (const reference of ["re_x", "re_y"]) {
      await prisma.$transaction((tx) =>
        issueCreditNote(tx, {
          invoiceId,
          selection: { by: "amount", grossMinor: 10_00 },
          refundReference: reference,
        }),
      );
    }
    // The AMOUNT does not identify a credit: two genuinely different partial
    // refunds may be for the same figure. The refund's own reference does.
    expect(await listCreditNotes(invoiceId)).toHaveLength(2);
  });

  it("refuses to credit something that is not an invoice", async () => {
    const invoiceId = await invoiced();
    const note = await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "amount", grossMinor: 10_00 },
        refundReference: "re_z",
      }),
    );
    await expect(
      prisma.$transaction((tx) =>
        issueCreditNote(tx, {
          invoiceId: note.id,
          selection: { by: "amount", grossMinor: 1_00 },
          refundReference: "re_zz",
        }),
      ),
    ).rejects.toMatchObject({ messageKey: "invoice.document_not_found" });
  });

  // --- several partial credits reconcile exactly ----------------------------

  it("credits an invoice to the cent across several partial notes", async () => {
    const invoiceId = await invoiced();
    let total = 0;
    for (const [index, amount] of [37_13, 1, 44_86].entries()) {
      const note = await prisma.$transaction((tx) =>
        issueCreditNote(tx, {
          invoiceId,
          selection: { by: "amount", grossMinor: amount },
          refundReference: `re_slice_${index}`,
        }),
      );
      total += note.grossMinor;
    }
    const last = await prisma.$transaction((tx) =>
      issueCreditNote(tx, {
        invoiceId,
        selection: { by: "remainder" },
        refundReference: "re_slice_last",
      }),
    );
    total += last.grossMinor;

    expect(total).toBe(122_00);
    expect(await remainingCreditable(invoiceId)).toBe(0);
    // And every note still verifies — the archive is consistent afterwards.
    expect((await verifyDocuments()).ok).toBe(true);
  });
});
