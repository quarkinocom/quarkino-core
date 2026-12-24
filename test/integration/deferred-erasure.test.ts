import { beforeEach, describe, expect, it, vi } from "vitest";
import { composeFirstParty } from "../helpers/composition.js";

const notifyMock = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("../../src/services/notifications/notify.js", () => notifyMock);

/** What is in the store, by key. */
const objects = new Map<string, string>();
vi.mock("../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: () => ({
      delete: (key: string) => {
        objects.delete(key);
        return Promise.resolve();
      },
    }),
  };
  return { ...mocked, storageForTarget: mocked.getMediaStorage };
});

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { eraseUserData } = await import("../../src/services/privacy/erasure.service.js");
const { dischargeDueErasures, listDueErasures, listPendingErasures } =
  await import("../../src/services/privacy/deferred-erasure.service.js");
const { LEGAL_DOCUMENT_RETENTION_YEARS_KEY } =
  await import("../../src/services/settings/legal-settings.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");

// The data registries read the known units' models (M76 D76.4): this file reads them with no app.
await composeFirstParty();

/**
 * Deferred erasure (M40, GDPR Art. 17(3)(b)).
 *
 * The retention obligation POSTPONES an erasure request; it does not cancel it.
 * Without the pending record, a person asks to be forgotten, the invoice is
 * retained, and nothing remembers that they asked — so in ten years the document
 * simply sits there. That is the difference between honouring a request late and
 * never honouring it, and it is what this file exists to hold.
 *
 * Anonymisation is deliberately NOT the mechanism. A scrubbed invoice is a
 * document that no longer satisfies the statute it exists to satisfy: the buyer
 * identity is mandatory content under Art. 226(5). So the document is kept whole
 * while the obligation stands, and deleted whole when it lapses.
 */
describe("deferred erasure (M40)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  async function customerWithInvoice(issuedAt = new Date(Date.UTC(2026, 4, 10))) {
    const user = await prisma.user.create({
      data: { email: "giulia@example.test", firstName: "Giulia", lastName: "Rossi" },
    });
    const order = await makeFiscalOrder({
      number: "ORD-P001",
      userId: user.id,
      email: "giulia@example.test",
      paidAt: issuedAt,
      lines: [{ title: "Nero Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
    });
    const reloaded = await findOrderById(order.id);
    const document = await prisma.$transaction((tx) =>
      issueInvoiceForOrder(tx, reloaded!, { at: issuedAt, effectiveAt: issuedAt }),
    );
    return { user, documentId: document!.id, documentNumber: document!.documentNumber };
  }

  const erase = (userId: string, email: string) =>
    prisma.$transaction((tx) => eraseUserData(tx, { id: userId, email, verifiedEmail: email }));

  // --- the whole cycle, which is the guard the milestone asked for ---------

  it("keeps the invoice, records the request, and carries it out when retention lapses", async () => {
    const issuedAt = new Date(Date.UTC(2026, 4, 10));
    const { user, documentId, documentNumber } = await customerWithInvoice(issuedAt);

    // 1. The erasure runs. The document survives.
    const report = await erase(user.id, user.email!);
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(1);

    // 2. …and the request is RECORDED against it rather than dropped.
    const pending = await listPendingErasures(user.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.documentNumber).toBe(documentNumber);
    expect(pending[0]!.dischargedAt).toBeNull();
    // Ten years from the END of the year of issue: 2026 + 10 → 1 January 2037.
    expect(pending[0]!.executableAt.toISOString()).toBe(
      new Date(Date.UTC(2037, 0, 1)).toISOString(),
    );
    expect(report.deferred).toEqual([
      { model: "LegalDocument", documentNumber, executableAt: pending[0]!.executableAt },
    ]);

    // 3. Nothing is due before then, however often the executor runs.
    expect(await listDueErasures(new Date(Date.UTC(2036, 11, 31)))).toEqual([]);
    const early = await dischargeDueErasures(new Date(Date.UTC(2036, 11, 31)));
    expect(early.discharged).toBe(0);
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(1);

    // 4. On the date, the document is DELETED IN FULL — not scrubbed — and the
    //    request is discharged.
    //    Its rendered pages go with it: one that is ready, and one nobody ever
    //    finished, which no sweep would have taken.
    objects.set("invoices/page.pdf", "Giulia Rossi");
    for (const [locale, rest] of [
      ["en", { status: "READY", storageKey: "invoices/page.pdf" }],
      ["fa", { status: "PENDING" }],
    ] as const) {
      await prisma.legalDocumentRender.create({
        data: { documentId, locale, calendar: "gregory", ...rest },
      });
    }
    const asOf = new Date(Date.UTC(2037, 0, 2));
    const result = await dischargeDueErasures(asOf);

    expect(result).toMatchObject({ due: 1, discharged: 1 });
    expect(result.documentNumbers).toEqual([documentNumber]);
    expect(objects.size).toBe(0);
    expect(await prisma.legalDocumentRender.count({ where: { documentId } })).toBe(0);
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(0);
    expect(await prisma.legalDocumentLine.count({ where: { documentId } })).toBe(0);

    const discharged = await prisma.pendingErasure.findFirstOrThrow({ where: { userId: user.id } });
    expect(discharged.dischargedAt).not.toBeNull();
    // The number stays as a VALUE, so the record still says what it was blocked
    // on; the link goes with the document, and the address goes because there is
    // nobody left to write to.
    expect(discharged.documentNumber).toBe(documentNumber);
    expect(discharged.legalDocumentId).toBeNull();
    expect(discharged.subjectEmail).not.toBe("giulia@example.test");
  });

  // --- the date on the record governs, not the setting ---------------------

  it("does not bring a document forward when the retention setting is shortened", async () => {
    const { user, documentId } = await customerWithInvoice();
    await erase(user.id, user.email!);

    // An operator shortens retention to one year AFTER the request was accepted.
    await prisma.setting.upsert({
      where: { key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY },
      update: { value: 1 },
      create: {
        key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY,
        value: 1,
        group: "legal",
        type: "NUMBER",
        label: "retention",
      },
    });

    const asOf = new Date(Date.UTC(2028, 0, 2));
    const result = await dischargeDueErasures(asOf);
    // The subject was told 2037. That date is the contract, and a setting
    // changed underneath it does not move somebody's document forward.
    expect(result.discharged).toBe(0);
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(1);
  });

  it("does not push an accepted request away when the setting is lengthened", async () => {
    const { user, documentId } = await customerWithInvoice();
    await erase(user.id, user.email!);

    await prisma.setting.upsert({
      where: { key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY },
      update: { value: 50 },
      create: {
        key: LEGAL_DOCUMENT_RETENTION_YEARS_KEY,
        value: 50,
        group: "legal",
        type: "NUMBER",
        label: "retention",
      },
    });

    const result = await dischargeDueErasures(new Date(Date.UTC(2037, 0, 2)));
    expect(result.discharged).toBe(1);
    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(0);
  });

  // --- the request cannot be silently discarded ----------------------------

  it("refuses to let anything else delete a document carrying an unhonoured request", async () => {
    const { user, documentId } = await customerWithInvoice();
    await erase(user.id, user.email!);

    // Even WITH the discharge flag set, the foreign key refuses: the pending
    // request would be discarded along with the document it is blocked on.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.erasure_discharge = 'on'`);
        await tx.legalDocumentLine.deleteMany({ where: { documentId } });
        await tx.legalDocument.delete({ where: { id: documentId } });
      }),
    ).rejects.toThrow();

    expect(await prisma.legalDocument.count({ where: { id: documentId } })).toBe(1);
    expect(await listPendingErasures(user.id)).toHaveLength(1);
  });

  it("records one request per document however many times a person asks", async () => {
    const { user } = await customerWithInvoice();
    await erase(user.id, user.email!);
    await erase(user.id, user.email!);
    // Asking twice is the same request, not a second one — and the second run
    // must not reset the date the subject was told.
    expect(await prisma.pendingErasure.count()).toBe(1);
  });

  // --- the escape hatch is narrow ------------------------------------------

  it("still refuses a delete without the discharge flag, and an update with it", async () => {
    const { documentId } = await customerWithInvoice();

    // No flag: refused exactly as before, which is every other path in the
    // codebase.
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM legal_documents WHERE id = '${documentId}'`),
    ).rejects.toThrow(/immutable once issued/);

    // Flag set, but an UPDATE: still refused. The hatch is DELETE-only, because
    // an issued document is never edited for any reason — a correction is a
    // credit note.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL app.erasure_discharge = 'on'`);
        await tx.$executeRawUnsafe(
          `UPDATE legal_documents SET buyer_name = 'x' WHERE id = '${documentId}'`,
        );
      }),
    ).rejects.toThrow(/immutable once issued/);
  });

  it("does not leak the flag to another transaction", async () => {
    const { documentId } = await customerWithInvoice();
    // `SET LOCAL` is scoped to its transaction. A later one has no such licence.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL app.erasure_discharge = 'on'`);
    });
    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM legal_documents WHERE id = '${documentId}'`),
    ).rejects.toThrow(/immutable once issued/);
  });

  // --- Art. 12/17: the subject is told -------------------------------------

  it("tells the subject what is retained and the date it expires", async () => {
    const { user, documentNumber } = await customerWithInvoice();
    const { softDeleteUserIfAllowed } =
      await import("../../src/repositories/user/user.repository.js");

    expect(await softDeleteUserIfAllowed(user.id)).toBe("ok");

    const call = notifyMock.notify.mock.calls.find(
      (entry) => entry[0] === "privacy.erasure_deferred",
    );
    expect(call).toBeDefined();
    expect(call![1]).toMatchObject({
      documentCount: "1",
      documentNumbers: documentNumber,
      retainedUntil: "2037-01-01",
    });
    // Sent to the address the request came from — after this it is a tombstone.
    expect(call![2]).toMatchObject({ user: "giulia@example.test" });
  });

  it("sends nothing when an erasure kept nothing", async () => {
    const user = await prisma.user.create({ data: { email: "nobody@example.test" } });
    const { softDeleteUserIfAllowed } =
      await import("../../src/repositories/user/user.repository.js");

    expect(await softDeleteUserIfAllowed(user.id)).toBe("ok");
    // A person with nothing retained needs no message about what was retained.
    expect(
      notifyMock.notify.mock.calls.filter((entry) => entry[0] === "privacy.erasure_deferred"),
    ).toHaveLength(0);
  });

  it("takes a credit note before its invoice, and an invoice waits for one not yet due", async () => {
    const { user, documentId } = await customerWithInvoice();
    const invoice = await prisma.legalDocument.findUniqueOrThrow({ where: { id: documentId } });
    const series = await prisma.numberingSeries.findUniqueOrThrow({
      where: { key: "credit_note" },
    });
    const { id: _id, taxBreakdown, jurisdictions, ...values } = invoice;
    const credit = await prisma.legalDocument.create({
      data: {
        ...values,
        taxBreakdown: taxBreakdown as object,
        jurisdictions: jurisdictions as object,
        kind: "CREDIT_NOTE",
        seriesId: series.id,
        documentNumber: "CN-HELD",
        reversesDocumentId: documentId,
      },
    });
    const due = new Date(Date.UTC(2037, 0, 1));
    const creditDue = new Date(Date.UTC(2038, 0, 1));
    for (const [legalDocumentId, documentNumber, executableAt] of [
      [documentId, invoice.documentNumber, due],
      [credit.id, "CN-HELD", creditDue],
    ] as const) {
      await prisma.pendingErasure.create({
        data: {
          userId: user.id,
          subjectEmail: "giulia@example.test",
          legalDocumentId,
          documentNumber,
          executableAt,
        },
      });
    }
    await prisma.legalDocumentRender.create({
      data: { documentId, locale: "en", calendar: "gregory" },
    });

    // The invoice's date has come and its credit note's has not: it waits,
    // which is nobody's failure, and its pages stay.
    const waiting = await dischargeDueErasures(new Date(Date.UTC(2037, 0, 2)));
    expect(waiting).toMatchObject({ due: 0, discharged: 0 });
    expect(await prisma.legalDocumentRender.count({ where: { documentId } })).toBe(1);

    const both = await dischargeDueErasures(new Date(Date.UTC(2038, 0, 2)));
    expect(both).toMatchObject({ due: 2, discharged: 2 });
    expect(await prisma.legalDocument.count()).toBe(0);
  });
});
