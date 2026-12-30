import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * Invoices and credit notes at the desk (#1470 D1): `GET /admin/fiscal-documents/`,
 * `GET /admin/fiscal-documents/{id}`, `GET /admin/fiscal-documents/{id}/pdf` and
 * `POST /admin/fiscal-documents/{id}/render`.
 *
 * A document belongs to the organisation of its ORDER, and that is the
 * narrowing every scenario that matters here leans on: a document of another
 * organisation is the 404 an unknown id is, and appears in no list, count or
 * search. The PDF is read out of private storage and sent through the API.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const objects = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => {
  // One fake, reached by both accessors: since #158 every stored file is
  // read from the location its row names, through `storageForTarget`.
  const mocked: Record<string, unknown> = {
    ...(await importOriginal<Record<string, unknown>>()),
    getMediaStorage: (): MediaStorage => ({
      async put({ key, body }) {
        objects.set(key!, body as Buffer);
        return key!;
      },
      async putStream() {
        throw new Error("putStream is not part of this path");
      },
      async getObject(key) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error(`no object at ${key}`);
        return { body: Readable.from(bytes) };
      },
      async delete(key) {
        objects.delete(key);
      },
      publicUrl(key) {
        return `memory://${key}`;
      },
      createUploadGrant: () => Promise.reject(new Error("not part of this path")),
      headObject: (key: string) => {
        const bytes = objects.get(key);
        return Promise.resolve(bytes ? { contentLength: bytes.length } : null);
      },
    }),
  };
  return { ...mocked, storageForTarget: mocked.getMediaStorage };
});

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase, seedOrderWorkflowForTest } = await import("../../helpers/db.js");
const { asAdmin, asAdminWithCapability, asOperatorIn } = await import("../../helpers/actors.js");
const { expectError, expectValidationError, expectNoInternalAnnotations } =
  await import("../../helpers/contract.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { issueInvoiceForOrder } = await import("../../../src/services/invoice/invoice.service.js");
const { issueCreditNote } = await import("../../../src/services/invoice/credit-note.service.js");
const { findOrderById } = await import("../../../src/repositories/order/order.repository.js");
const { invoiceRenderQueue } = await import("../../../src/lib/queue/queues.js");
const { requestDocumentRender, runDocumentRender } =
  await import("../../../src/services/invoice/render.service.js");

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
  objects.clear();
  vi.clearAllMocks();
});

type Headers = Record<string, string | undefined>;
const GARBAGE = { cookie: "access_token=not-a-real-token" };
const MISSING = "cmzzzzzzzzzzzzzzzzzzzzzzz";
const BASE = "/admin/fiscal-documents";

const get = (headers: Headers, url: string) => app.inject({ method: "GET", url, headers });
const post = (headers: Headers, url: string, payload: object = {}) =>
  app.inject({ method: "POST", url, headers, payload });

async function operator(): Promise<Headers> {
  return { cookie: (await asAdmin(app)).cookie };
}

/** A paid order with its issued invoice, in the organisation `organizationId` (the root's by default). */
async function invoiced(options: { organizationId?: string; number?: string } = {}) {
  seq += 1;
  const order = await makeFiscalOrder({
    number: options.number ?? `ORD-FD-${seq}-${Math.random().toString(36).slice(2, 6)}`,
    userId: null,
    lines: [
      {
        title: "Walnut chair",
        reference: "NT-01",
        unitPriceMinor: 122_00,
        netMinor: 100_00,
        taxMinor: 22_00,
      },
    ],
  });
  if (options.organizationId) {
    await prisma.order.update({
      where: { id: order.id },
      data: { organizationId: options.organizationId },
    });
  }
  const reloaded = await findOrderById(order.id);
  const invoice = (await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!)))!;
  return { order, invoice };
}

const creditNoteFor = (invoiceId: string, reference: string, grossMinor: number) =>
  prisma.$transaction((tx) =>
    issueCreditNote(tx, {
      invoiceId,
      refundReference: reference,
      selection: { by: "amount", grossMinor },
    } as Parameters<typeof issueCreditNote>[1]),
  );

const ids = (res: { json: () => { documents: { id: string }[] } }) =>
  res.json().documents.map((d) => d.id);

async function twoOrganizations() {
  const tag = Math.random().toString(36).slice(2, 8);
  const a = await prisma.organization.create({ data: { key: `org-a-${tag}`, name: "A" } });
  const b = await prisma.organization.create({ data: { key: `org-b-${tag}`, name: "B" } });
  const H = (await asOperatorIn(app, a, ["orders:manage"])).headers;
  const ours = await invoiced({ organizationId: a.id });
  const theirs = await invoiced({ organizationId: b.id });
  return { H, ours, theirs, a, b };
}

describe("GET /admin/fiscal-documents/ — every invoice and credit note", () => {
  it("S1 lists invoices and credit notes, newest first, with the order and the invoice a note corrects", async () => {
    const H = await operator();
    const first = await invoiced({ number: "ORD-FD-A" });
    const second = await invoiced({ number: "ORD-FD-B" });
    const note = await creditNoteFor(first.invoice.id, "refund-1", 50_00);

    const res = await get(H, `${BASE}/`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    const body = res.json();
    expect(body).toMatchObject({ total: 3, page: 1 });
    expect(body.documents).toHaveLength(3);
    const byId = new Map(body.documents.map((d: { id: string }) => [d.id, d]));
    expect(byId.get(note.id)).toMatchObject({
      kind: "CREDIT_NOTE",
      orderNumber: "ORD-FD-A",
      reversesDocumentId: first.invoice.id,
      reversesDocumentNumber: first.invoice.documentNumber,
    });
    expect(byId.get(second.invoice.id)).toMatchObject({
      kind: "INVOICE",
      orderNumber: "ORD-FD-B",
      grossMinor: 122_00,
      reversesDocumentId: null,
    });
    expectNoInternalAnnotations(body);
  });

  it("S2 filters by kind, order and number, each with the filtered total, and sorts by the declared contract", async () => {
    const H = await operator();
    const first = await invoiced({ number: "ORD-FD-ALPHA" });
    const second = await invoiced({ number: "ORD-FD-BETA" });
    const note = await creditNoteFor(first.invoice.id, "refund-1", 50_00);

    const notes = await get(H, `${BASE}/?kind=CREDIT_NOTE`);
    expect(ids(notes)).toEqual([note.id]);
    expect(notes.json().total).toBe(1);
    expect(ids(await get(H, `${BASE}/?orderId=${second.order.id}`))).toEqual([second.invoice.id]);
    expect(ids(await get(H, `${BASE}/?q=beta`))).toEqual([second.invoice.id]);
    expect(ids(await get(H, `${BASE}/?q=${first.invoice.documentNumber.toLowerCase()}`))).toContain(
      first.invoice.id,
    );
    // The order's number as a Persian keyboard types it (#364).
    const digits = await invoiced({ number: "48213907" });
    expect(ids(await get(H, `${BASE}/?q=${encodeURIComponent("۴۸۲۱۳۹۰۷")}`))).toEqual([
      digits.invoice.id,
    ]);
    expect((await get(H, `${BASE}/?q=%25`)).json().total).toBe(0);

    const asc = await get(H, `${BASE}/?sort=total&kind=INVOICE`);
    expect(ids(asc)).toHaveLength(3);
    expectValidationError(await get(H, `${BASE}/?sort=checksum`), "sort");
  });

  it("S3 bounds by issue date, and answers an empty set with a 200", async () => {
    const H = await operator();
    await invoiced();
    const today = new Date().toISOString().slice(0, 10);
    expect((await get(H, `${BASE}/?issuedFrom=${today}`)).json().total).toBe(1);
    expect((await get(H, `${BASE}/?issuedFrom=2099-01-01`)).json()).toMatchObject({
      documents: [],
      total: 0,
    });
    expect((await get(H, `${BASE}/?issuedTo=2000-01-01`)).json().total).toBe(0);
    expectError(await get(H, `${BASE}/?issuedFrom=yesterday-ish`), 400);
  });

  it("S4 pages", async () => {
    const H = await operator();
    await invoiced();
    await invoiced();
    await invoiced();
    const page2 = await get(H, `${BASE}/?page=2&pageSize=2`);
    expect(page2.json().documents).toHaveLength(1);
    expect(page2.json().total).toBe(3);
    expectValidationError(await get(H, `${BASE}/?pageSize=500`), "pageSize");
  });

  it("S5 🔴 shows an operator the documents of the organisation they act in, and counts only those", async () => {
    const { H, ours, theirs } = await twoOrganizations();
    const res = await get(H, `${BASE}/`);
    expect(ids(res)).toEqual([ours.invoice.id]);
    expect(res.json().total).toBe(1);
    expect(ids(await get(H, `${BASE}/?q=${theirs.order.orderNumber}`))).toEqual([]);
    expect(ids(await get(H, `${BASE}/?orderId=${theirs.order.id}`))).toEqual([]);
  });

  it("S6 is closed to the anonymous, to a bad token and to an operator who cannot list orders", async () => {
    expectError(await get({}, `${BASE}/`), 401);
    expectError(await get(GARBAGE, `${BASE}/`), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/`), 403);
  });
});

describe("GET /admin/fiscal-documents/{id} — one document, as it was issued", () => {
  it("S7 answers the lines, the parties as values, the credit notes and the rendered pages", async () => {
    const H = await operator();
    const { invoice } = await invoiced();
    const note = await creditNoteFor(invoice.id, "refund-1", 50_00);
    const { render } = await requestDocumentRender(invoice.id, "en");

    const res = await get(H, `${BASE}/${invoice.id}`);
    expect(res.statusCode).toBe(200);
    const { document } = res.json();
    expect(document).toMatchObject({
      id: invoice.id,
      kind: "INVOICE",
      currency: "EUR",
      netMinor: 100_00,
      taxMinor: 22_00,
      grossMinor: 122_00,
      seller: { legalName: "Atelier Nero S.r.l.", vatNumber: "IT01234567890" },
      lines: [{ title: "Walnut chair", quantity: 1, grossMinor: 122_00 }],
      creditNotes: [{ id: note.id, grossMinor: 50_00 }],
      renders: [{ id: render.id, locale: "en", status: "PENDING", attemptCount: 0 }],
    });
    expect(document.buyer).toHaveProperty("email");
    expect(JSON.stringify(document)).not.toContain("storageKey");
    expect(JSON.stringify(document)).not.toContain("contentHash");

    const credit = (await get(H, `${BASE}/${note.id}`)).json().document;
    expect(credit).toMatchObject({ kind: "CREDIT_NOTE", reversesDocumentId: invoice.id });
    expect(credit.creditNotes).toEqual([]);
  });

  it("S8 an id that names nothing is a 404 in the envelope", async () => {
    expectError(await get(await operator(), `${BASE}/${MISSING}`), 404);
  });

  it("S9 🔴 another organisation's document is the 404 an unknown id is", async () => {
    const { H, ours, theirs } = await twoOrganizations();
    const refused = await get(H, `${BASE}/${theirs.invoice.id}`);
    const unknown = await get(H, `${BASE}/${MISSING}`);
    expectError(refused, 404);
    expect(refused.json()).toEqual(unknown.json());
    expect((await get(H, `${BASE}/${ours.invoice.id}`)).statusCode).toBe(200);
  });

  it("S10 is closed to the anonymous, to a bad token and to an operator who cannot view orders", async () => {
    const { invoice } = await invoiced();
    expectError(await get({}, `${BASE}/${invoice.id}`), 401);
    expectError(await get(GARBAGE, `${BASE}/${invoice.id}`), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/${invoice.id}`), 403);
  });
});

describe("GET /admin/fiscal-documents/{id}/pdf — the file, never a URL", () => {
  it("S11 sends the rendered bytes with a filename, and asks for the render when there is none", async () => {
    const H = await operator();
    const { invoice } = await invoiced();

    // Nothing rendered yet: 202 and the state, and the work is queued.
    const pending = await get(H, `${BASE}/${invoice.id}/pdf`);
    expect(pending.statusCode).toBe(202);
    expect(pending.json().render).toMatchObject({ status: "PENDING" });
    expect(invoiceRenderQueue.add).toHaveBeenCalled();

    // The worker's job, through the same storage the endpoint reads from.
    const row = await prisma.legalDocumentRender.findFirstOrThrow({
      where: { documentId: invoice.id },
    });
    await runDocumentRender({ renderId: row.id });

    const res = await get(H, `${BASE}/${invoice.id}/pdf`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("application/pdf");
    expect(res.headers["content-disposition"]).toContain(`${invoice.documentNumber}.pdf`);
    expect(res.headers["cache-control"]).toBe("private, no-store");
    expect(res.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(res.body).not.toContain("memory://");
  });

  it("S12 asks for the language named, and refuses a malformed one", async () => {
    const H = await operator();
    const { invoice } = await invoiced();
    await get(H, `${BASE}/${invoice.id}/pdf?locale=fa`);
    await expectPersisted("legalDocumentRender", { documentId: invoice.id }, { locale: "fa" });
    expectValidationError(
      await get(H, `${BASE}/${invoice.id}/pdf?locale=not%20a%20locale`),
      "locale",
    );
  });

  it("S13 🔴 refuses another organisation's document, and starts no render for it", async () => {
    const { H, theirs } = await twoOrganizations();
    expectError(await get(H, `${BASE}/${theirs.invoice.id}/pdf`), 404);
    expect(
      await prisma.legalDocumentRender.count({ where: { documentId: theirs.invoice.id } }),
    ).toBe(0);
  });

  it("S14 is closed to the anonymous and to an operator who cannot view orders", async () => {
    const { invoice } = await invoiced();
    expectError(await get({}, `${BASE}/${invoice.id}/pdf`), 401);
    const other = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await get({ cookie: other.cookie }, `${BASE}/${invoice.id}/pdf`), 403);
    expect(await prisma.legalDocumentRender.count()).toBe(0);
  });
});

describe("POST /admin/fiscal-documents/{id}/render — try a page again", () => {
  it("S15 queues a page, puts a failed one back to PENDING once, and records who asked", async () => {
    const admin = await asAdmin(app);
    const H = { cookie: admin.cookie };
    const { invoice } = await invoiced();

    const first = await post(H, `${BASE}/${invoice.id}/render`, { locale: "en" });
    expect(first.statusCode).toBe(202);
    const renderId = first.json().render.id as string;
    await expectPersisted("legalDocumentRender", { id: renderId }, { status: "PENDING" });

    await prisma.legalDocumentRender.update({
      where: { id: renderId },
      data: { status: "FAILED", error: "boom", attemptCount: 3 },
    });
    const again = await post(H, `${BASE}/${invoice.id}/render`, { locale: "en" });
    expect(again.statusCode).toBe(202);
    expect(again.json().render).toMatchObject({ id: renderId, status: "PENDING" });
    await expectPersisted(
      "legalDocumentRender",
      { id: renderId },
      { status: "PENDING", error: null },
    );

    // A worker that died mid-page leaves RUNNING behind, which nobody else moves.
    await prisma.legalDocumentRender.update({
      where: { id: renderId },
      data: { status: "RUNNING" },
    });
    const running = await post(H, `${BASE}/${invoice.id}/render`, { locale: "en" });
    expect(running.json().render).toMatchObject({ status: "RUNNING" });
    await prisma.$executeRaw`UPDATE legal_document_renders SET updated_at = now() - interval '11 minutes' WHERE id = ${renderId}`;
    const abandoned = await post(H, `${BASE}/${invoice.id}/render`, { locale: "en" });
    expect(abandoned.json().render).toMatchObject({ id: renderId, status: "PENDING" });

    const audits = await prisma.auditLog.findMany({
      where: { action: "fiscal_document.render_requested" },
    });
    expect(audits).toHaveLength(3);
    expect(audits[0]).toMatchObject({
      actorId: admin.id,
      targetType: "legal_document",
      targetId: invoice.id,
    });
    expect(JSON.stringify(audits[0]!.metadata)).not.toContain("boom");
  });

  it("S16 a page that is READY is answered as it is, 200, and nothing is queued or recorded", async () => {
    const H = await operator();
    const { invoice } = await invoiced();
    const { render } = await requestDocumentRender(invoice.id, "en");
    await runDocumentRender({ renderId: render.id });
    vi.clearAllMocks();

    const res = await post(H, `${BASE}/${invoice.id}/render`, { locale: "en" });
    expect(res.statusCode).toBe(200);
    expect(res.json().render).toMatchObject({ id: render.id, status: "READY" });
    expect(res.json().render.sizeBytes).toBeGreaterThan(0);
    expect(invoiceRenderQueue.add).not.toHaveBeenCalled();
    expect(
      await prisma.auditLog.count({ where: { action: "fiscal_document.render_requested" } }),
    ).toBe(0);
  });

  it("S17 refuses an unknown property and a malformed locale, naming the field", async () => {
    const H = await operator();
    const { invoice } = await invoiced();
    expectValidationError(
      await post(H, `${BASE}/${invoice.id}/render`, { locale: "xx xx" }),
      "locale",
    );
    expectValidationError(await post(H, `${BASE}/${invoice.id}/render`, { force: true }));
    expect(await prisma.legalDocumentRender.count()).toBe(0);
  });

  it("S18 an id that names nothing is a 404", async () => {
    expectError(await post(await operator(), `${BASE}/${MISSING}/render`), 404);
  });

  it("S19 🔴 another organisation's document is a 404, with no render and no audit row", async () => {
    const { H, ours, theirs } = await twoOrganizations();
    expectError(await post(H, `${BASE}/${theirs.invoice.id}/render`), 404);
    expect(
      await prisma.legalDocumentRender.count({ where: { documentId: theirs.invoice.id } }),
    ).toBe(0);
    expect(await prisma.auditLog.count()).toBe(0);
    expect((await post(H, `${BASE}/${ours.invoice.id}/render`)).statusCode).toBe(202);
  });

  it("S20 is closed to the anonymous, to a bad token, and to an operator holding only the orders' reports", async () => {
    const { invoice } = await invoiced();
    expectError(await post({}, `${BASE}/${invoice.id}/render`), 401);
    expectError(await post(GARBAGE, `${BASE}/${invoice.id}/render`), 401);
    const none = await asAdminWithCapability(app, ["content:manage"]);
    expectError(await post({ cookie: none.cookie }, `${BASE}/${invoice.id}/render`), 403);
    // An operator who may read the orders' REPORTS and nothing of the orders: the
    // aggregate right does not reach the records, and so not the work either.
    const report = await asAdminWithCapability(app, ["orders:report"]);
    expectError(await get({ cookie: report.cookie }, `${BASE}/${invoice.id}`), 403);
    expectError(await post({ cookie: report.cookie }, `${BASE}/${invoice.id}/render`), 403);
    expect(await prisma.legalDocumentRender.count()).toBe(0);
  });
});
