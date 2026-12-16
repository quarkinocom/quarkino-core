import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * Endpoint QA — GET /me/orders/{id}/documents  (tier 2, user).
 * Scenarios: docs/endpoints/scenarios/orders/GET_me_orders_id_documents.md
 * Depends on: GET /me/orders/{id} (the same visibility rule).
 *
 * 🔴 THE SCENARIO CLASS IS IMMUTABILITY OVER TIME, AND IT IS ONLY DEMONSTRATED
 * BY MOVING THINGS.
 *
 * A fiscal document must reproduce what was ISSUED, not what today's code would
 * compute. Every field of it has a live source it could have been read from
 * instead — the legal entity in settings, the tax rates in their tables, the
 * customer's address on the order, the product titles on the lines. S3 changes
 * all four and requires the response to be **byte-identical**, because an
 * assertion that only names today's values agrees with a recomputing
 * implementation and stops agreeing the day anything moves.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { expectError, expectNoPii, expectNoInternalAnnotations } =
  await import("../../helpers/contract.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../../src/services/invoice/invoice.service.js");
const { issueCreditNote } = await import("../../../src/services/invoice/credit-note.service.js");
const { findOrderById } = await import("../../../src/repositories/order/order.repository.js");

let app: FastifyInstance;
let seq = 0;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await seedOrderWorkflowForTest();
  await seedSellerIdentity();
  vi.clearAllMocks();
});

interface Fixture {
  customerId: string;
  orderId: string;
  invoiceId: string;
  cookie: string;
}

/** A customer, one paid two-line order, and its issued invoice. */
async function invoiced(): Promise<Fixture> {
  seq += 1;
  const customer = await prisma.user.create({
    data: { email: `buyer-${seq}-${Math.random().toString(36).slice(2)}@example.test` },
  });
  const order = await makeFiscalOrder({
    number: `ORD-DOC-${seq}-${Math.random().toString(36).slice(2)}`,
    userId: customer.id,
    lines: [
      {
        title: "Walnut chair",
        reference: "NT-01",
        unitPriceMinor: 122_00,
        netMinor: 100_00,
        taxMinor: 22_00,
      },
      {
        title: "Oak stool",
        reference: "NT-02",
        unitPriceMinor: 61_00,
        netMinor: 50_00,
        taxMinor: 11_00,
      },
    ],
  });
  const reloaded = await findOrderById(order.id);
  const invoice = (await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!)))!;
  return {
    customerId: customer.id,
    orderId: order.id,
    invoiceId: invoice.id,
    cookie: `access_token=${app.jwt.sign({ userId: customer.id })}`,
  };
}

/** An order with no document at all — the backfill's insufficiency list. */
async function withoutDocument(): Promise<Fixture> {
  seq += 1;
  const customer = await prisma.user.create({
    data: { email: `nodoc-${seq}-${Math.random().toString(36).slice(2)}@example.test` },
  });
  const order = await makeFiscalOrder({
    number: `ORD-NODOC-${seq}-${Math.random().toString(36).slice(2)}`,
    userId: customer.id,
    lines: [{ title: "Chair", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
  });
  return {
    customerId: customer.id,
    orderId: order.id,
    invoiceId: "",
    cookie: `access_token=${app.jwt.sign({ userId: customer.id })}`,
  };
}

const creditNoteFor = (invoiceId: string, reference: string, grossMinor: number) =>
  prisma.$transaction((tx) =>
    issueCreditNote(tx, {
      invoiceId,
      refundReference: reference,
      selection: { by: "amount", grossMinor },
    } as Parameters<typeof issueCreditNote>[1]),
  );

const list = (fixture: Fixture, orderId = fixture.orderId) =>
  app.inject({
    method: "GET",
    url: `/me/orders/${orderId}/documents`,
    headers: { cookie: fixture.cookie },
  });

describe("GET /me/orders/{id}/documents — the customer's own fiscal record", () => {
  it("S1 200 — one issued invoice, with its lines and its own frozen money", async () => {
    const fixture = await invoiced();
    const res = await list(fixture);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");

    const { documents } = res.json() as { documents: Record<string, unknown>[] };
    expect(documents).toHaveLength(1);
    expect(documents[0]).toMatchObject({
      kind: "INVOICE",
      documentNumber: "INV-2026-000001",
      currency: "EUR",
      netMinor: 150_00,
      taxMinor: 33_00,
      grossMinor: 183_00,
      reversesDocumentNumber: null,
    });
    // The lines carry their own unit, stored on the document rather than
    // derived at read time — a document has to be self-describing.
    expect(documents[0]!.lines).toEqual([
      {
        title: "Walnut chair",
        reference: "NT-01",
        quantity: 1,
        unit: "piece",
        netMinor: 100_00,
        taxMinor: 22_00,
        grossMinor: 122_00,
      },
      {
        title: "Oak stool",
        reference: "NT-02",
        quantity: 1,
        unit: "piece",
        netMinor: 50_00,
        taxMinor: 11_00,
        grossMinor: 61_00,
      },
    ]);
  });

  it("S2 200 — 🔴 a credit note is listed beside the invoice it reverses, BY NUMBER (bundle AC 3)", async () => {
    const fixture = await invoiced();
    await creditNoteFor(fixture.invoiceId, "re_1", 61_00);

    const { documents } = (await list(fixture)).json() as {
      documents: { kind: string; documentNumber: string; reversesDocumentNumber: string | null }[];
    };
    expect(documents).toHaveLength(2);
    const [invoice, note] = documents;
    expect(invoice!.kind).toBe("INVOICE");
    expect(note!.kind).toBe("CREDIT_NOTE");
    // The number, not the id: a customer reading their own record has to be
    // able to say WHICH document was corrected, and an opaque id says nothing.
    expect(note!.reversesDocumentNumber).toBe(invoice!.documentNumber);
    expect(note!.documentNumber).toMatch(/^CN-\d{4}-\d{6}$/);
    // A separate series from the invoice's, so a credit note never consumes an
    // invoice number and leaves an unrepairable gap.
    expect(note!.documentNumber).not.toMatch(/^INV-/);
  });

  it("S3 200 — 🔴 the document does not move when everything it was derived from does (AC 2)", async () => {
    const fixture = await invoiced();
    const before = (await list(fixture)).body;

    // Each of these is a live source the document could have been read from.
    await prisma.setting.updateMany({
      where: { key: "legal_name" },
      data: { value: "Renamed Holdings SpA" },
    });
    await prisma.setting.updateMany({
      where: { key: "vat_number" },
      data: { value: "IT99999999999" },
    });
    await prisma.orderLine.updateMany({
      where: { orderId: fixture.orderId },
      data: { title: "A COMPLETELY DIFFERENT PRODUCT" },
    });
    await prisma.order.update({
      where: { id: fixture.orderId },
      data: {
        totalCents: 999_99,
        netCents: 1,
        vatCents: 2,
        shipTo: { firstName: "Somebody", lastName: "Else", city: "Elsewhere" },
        taxBreakdown: [{ key: "vat", label: "VAT", percent: 5, amountMinor: 1 }],
      },
    });

    // Byte-identical. Naming today's values instead would agree with a
    // recomputing implementation right up until somebody changed a rate.
    expect((await list(fixture)).body).toBe(before);
  });

  it("S4 200 — an order with no stored document answers, rather than 500ing (bundle AC 4)", async () => {
    const fixture = await withoutDocument();
    const res = await list(fixture);
    // The backfill's insufficiency list, and any instance that has not
    // backfilled. An empty list is an answer; a 500 is a support ticket.
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ documents: [] });
    expect(await prisma.legalDocument.count({ where: { orderId: fixture.orderId } })).toBe(0);
  });

  it("S5 404 — 🔴 another customer's order and an unknown id are the same refusal (bundle AC 1)", async () => {
    const mine = await invoiced();
    const theirs = await invoiced();

    const cross = await list(mine, theirs.orderId);
    const nowhere = await list(mine, "cmnot0000000000000000000");
    expectError(cross, 404, "NOT_FOUND");
    // Compared rather than each checked against 404: two different bodies would
    // tell a stranger which order ids carry documents.
    expect(cross.statusCode).toBe(nowhere.statusCode);
    expect(cross.body).toBe(nowhere.body);
    // And the refusal is real — their document does exist.
    expect(await prisma.legalDocument.count({ where: { orderId: theirs.orderId } })).toBe(1);
  });

  it("S6 401 — no cookie and a garbage token are both refused", async () => {
    const fixture = await invoiced();
    expectError(
      await app.inject({ method: "GET", url: `/me/orders/${fixture.orderId}/documents` }),
      401,
    );
    expectError(
      await app.inject({
        method: "GET",
        url: `/me/orders/${fixture.orderId}/documents`,
        headers: { cookie: "access_token=not-a-jwt" },
      }),
      401,
    );
  });

  it("S7 404 — a DRAFT is refused to the customer it belongs to", async () => {
    const fixture = await invoiced();
    await prisma.order.update({ where: { id: fixture.orderId }, data: { stateKey: "draft" } });
    // `customerVisible` is a property of the STATE, and this endpoint composes
    // the same predicate every customer-facing order read does.
    expectError(await list(fixture), 404, "NOT_FOUND");
  });

  it("S8 200 — 🔴 the seller's registration number is stored and never served (bundle AC 5)", async () => {
    const fixture = await invoiced();
    // It is on the ROW — so the assertion below is about the projection, not
    // about a field that happens to be empty.
    const stored = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: fixture.orderId },
    });
    expect(stored.sellerRegistrationNumber).toBeTruthy();
    expect(stored.sellerVatNumber).toBeTruthy();

    const res = await list(fixture);
    expect(res.body).not.toContain(stored.sellerRegistrationNumber!);
    expect(res.body).not.toContain("sellerRegistration");
    expect(res.body).not.toContain("sellerVat");
    // The whole seller block is absent, not merely the registration number.
    for (const field of ["sellerLegalName", "sellerPhone", "sellerCity", "sellerCountryCode"]) {
      expect(res.body).not.toContain(field);
    }
  });

  it("S9 200 — the document's own internal bookkeeping stays internal", async () => {
    const fixture = await invoiced();
    const stored = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: fixture.orderId },
    });
    expect(stored.contentHash).toHaveLength(64);

    const res = await list(fixture);
    expectNoPii(res.json());
    expectNoInternalAnnotations(res.json());
    // The integrity hash and the payment reference are the instance's own
    // audit trail. `verifyDocument` in `integrity.service.ts` is what reads the
    // hash, and `test/integration/legal-document-integrity.test.ts` covers it —
    // the customer's read serves the stored row and does not re-verify it.
    expect(res.body).not.toContain(stored.contentHash);
    expect(res.body).not.toContain("paymentReference");
    expect(res.body).not.toContain("seriesId");
  });

  it("S10 200 — two credit notes against one invoice each name it, and the list stays in issue order", async () => {
    const fixture = await invoiced();
    await creditNoteFor(fixture.invoiceId, "re_first", 61_00);
    await creditNoteFor(fixture.invoiceId, "re_second", 22_00);

    interface DocumentRow {
      kind: string;
      documentNumber: string;
      reversesDocumentNumber: string | null;
      issuedAt: string;
    }
    const { documents } = (await list(fixture)).json() as { documents: DocumentRow[] };

    expect(documents.map((d) => d.kind)).toEqual(["INVOICE", "CREDIT_NOTE", "CREDIT_NOTE"]);
    for (const note of documents.slice(1)) {
      expect(note.reversesDocumentNumber).toBe(documents[0]!.documentNumber);
    }
    // Issue order, so a refund's note is read beside the invoice it corrects
    // rather than in whatever order the database returned.
    const issued = documents.map((d) => new Date(d.issuedAt).getTime());
    expect([...issued].sort((a, b) => a - b)).toEqual(issued);
  });

  it("S11 — 🔴 a stored document cannot be edited at all: the database refuses (bundle AC 2)", async () => {
    const fixture = await invoiced();
    const document = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: fixture.orderId },
    });

    // 🔴 THE REAL GUARANTEE IS A TRIGGER, NOT A MAPPER.
    //
    // S3 shows this endpoint does not follow the live sources. That is a
    // property of `getMyOrderDocuments`, and a future refactor could lose it.
    // What cannot be lost is below: `legal_documents_no_update` refuses every
    // UPDATE and every DELETE on a document and on its lines, so "immutable
    // over time" is enforced where no application change can reach it.
    //
    // The message is asserted, not just the rejection: it is what a developer
    // meets at 2am, and it names the remedy — correct it with a credit note.
    await expect(
      prisma.legalDocument.update({
        where: { id: document.id },
        data: { grossMinor: 1 },
      }),
    ).rejects.toThrow(/immutable once issued/);

    await expect(
      prisma.legalDocumentLine.updateMany({
        where: { documentId: document.id },
        data: { title: "Something else" },
      }),
    ).rejects.toThrow(/immutable once issued/);

    await expect(prisma.legalDocument.delete({ where: { id: document.id } })).rejects.toThrow(
      /immutable once issued/,
    );

    // Untouched, and still served exactly as before.
    const after = await prisma.legalDocument.findFirstOrThrow({ where: { id: document.id } });
    expect(after.grossMinor).toBe(document.grossMinor);
    expect((await list(fixture)).statusCode).toBe(200);
  });

  it("S12 200 — the empty case and the populated case answer the same shape", async () => {
    const empty = await withoutDocument();
    const full = await invoiced();
    // A collection endpoint whose empty answer is a different shape is one
    // every client has to special-case. Both are `{documents: []}`-shaped.
    expect(Object.keys((await list(empty)).json())).toEqual(Object.keys((await list(full)).json()));
    expect(Array.isArray((await list(empty)).json().documents)).toBe(true);
  });
});

/**
 * The download endpoint's own file is `test/endpoint/orders/order-document-pdf.test.ts`, which
 * mocks the media storage, renders real bytes and covers the file handoff, the
 * enumeration-oracle equality and the two retryable-202 cases. What is here is
 * only what that file does not reach and this bundle's criteria need: the
 * behaviour when the order has no document at all, and the isolation between
 * one order's documents and another's.
 *
 * Two tests of one rule disagree the day the rule changes, so nothing above is
 * re-asserted here.
 */
describe("GET /me/orders/{id}/documents/{documentId}/pdf — the gaps T30.92 adds", () => {
  const pdf = (fixture: Fixture, orderId: string, documentId: string) =>
    app.inject({
      method: "GET",
      url: `/me/orders/${orderId}/documents/${documentId}/pdf`,
      headers: { cookie: fixture.cookie },
    });

  it("S1 404 — an order with no documents refuses every document id (bundle AC 4)", async () => {
    const fixture = await withoutDocument();
    // The list answers 200 with an empty array; the download has nothing to
    // hand over and says so. Both are answers — neither is a 500.
    const res = await pdf(fixture, fixture.orderId, "cmnot0000000000000000000");
    expectError(res, 404, "NOT_FOUND");
  });

  it("S2 404 — 🔴 a real document id from ANOTHER order is refused on this one", async () => {
    const mine = await invoiced();
    const theirs = await invoiced();
    const foreign = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: theirs.orderId },
    });

    // The caller owns the order in the path and the document id is real — it
    // simply belongs elsewhere. The document lookup is scoped to the order
    // already proven to be the caller's, so this is the same refusal as an id
    // that never existed.
    const real = await pdf(mine, mine.orderId, foreign.id);
    const invented = await pdf(mine, mine.orderId, "cmnot0000000000000000000");
    expectError(real, 404, "NOT_FOUND");
    expect(real.body).toBe(invented.body);
    // Non-vacuous: the foreign document really is there.
    expect(await prisma.legalDocument.count({ where: { id: foreign.id } })).toBe(1);
  });

  it("S3 401 — no cookie and a garbage token, before any document is looked up", async () => {
    const fixture = await invoiced();
    const document = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: fixture.orderId },
    });
    expectError(
      await app.inject({
        method: "GET",
        url: `/me/orders/${fixture.orderId}/documents/${document.id}/pdf`,
      }),
      401,
    );
    expectError(
      await app.inject({
        method: "GET",
        url: `/me/orders/${fixture.orderId}/documents/${document.id}/pdf`,
        headers: { cookie: "access_token=not-a-jwt" },
      }),
      401,
    );
  });

  it("S4 404 — a DRAFT order's document is not downloadable", async () => {
    const fixture = await invoiced();
    const document = await prisma.legalDocument.findFirstOrThrow({
      where: { orderId: fixture.orderId },
    });
    await prisma.order.update({ where: { id: fixture.orderId }, data: { stateKey: "draft" } });
    // The order visibility check runs before the document lookup, so a draft
    // refuses a document that genuinely exists.
    expectError(await pdf(fixture, fixture.orderId, document.id), 404, "NOT_FOUND");
  });
});
