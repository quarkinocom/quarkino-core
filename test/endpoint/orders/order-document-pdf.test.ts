import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

/**
 * The customer's PDF download over HTTP (T62.5, #316) — the surface contract
 * around the lifecycle `test/integration/invoice-render.test.ts` proves.
 *
 * 🔴 AC 5 IS AN EQUALITY, NOT TWO STATUS CHECKS. A document id from another
 * customer's order and one that never existed must produce the SAME refusal —
 * compared to each other, byte for byte, because two 404s with different
 * bodies are an enumeration oracle for document ids.
 *
 * 🔴 AC 7 IS "RETRYABLE, NEVER BROKEN": a render still in flight answers 202
 * with the state, and a queue outage answers the same 202 rather than a 500 —
 * the row is PENDING either way and the next request re-enqueues it.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

// The endpoint reads the artefact back through the process-wide storage
// singleton, so THAT is what the test replaces — with a Map.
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
      // Inlined rather than the shared helpers: this is a `vi.mock` factory, which
      // is hoisted above the imports, so it must not reach for one. `objects` is
      // `vi.hoisted` and is the one binding that is safe here.
      createUploadGrant: () =>
        Promise.reject(new Error("createUploadGrant is not part of this path")),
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
const { makeFiscalOrder, seedSellerIdentity } = await import("../../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../../src/services/invoice/invoice.service.js");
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
  await prisma.setting.createMany({
    data: [
      {
        key: "reports_timezone",
        group: "commerce",
        label: "tz",
        type: "SELECT",
        value: "Asia/Tehran",
      },
      {
        key: "instance_calendar",
        group: "commerce",
        label: "cal",
        type: "SELECT",
        value: "persian",
      },
    ],
  });
  objects.clear();
  vi.clearAllMocks();
});

/** A customer with a session, one paid order, and one issued invoice. */
async function customerWithDocument() {
  seq += 1;
  const customer = await prisma.user.create({
    data: { email: `buyer-${seq}-${Math.random().toString(36).slice(2)}@x.com` },
  });
  const order = await makeFiscalOrder({
    number: `ORD-PDF-${seq}`,
    userId: customer.id,
    lines: [
      {
        title: "صندلی چوبی دست‌ساز",
        reference: "NT-01",
        unitPriceMinor: 122_00,
        netMinor: 100_00,
        taxMinor: 22_00,
      },
    ],
  });
  const reloaded = await findOrderById(order.id);
  const document = (await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!)))!;
  return {
    order,
    document,
    cookie: `access_token=${app.jwt.sign({ userId: customer.id })}`,
  };
}

describe("GET /me/orders/:id/documents/:documentId/pdf — the branded page (T62.5)", () => {
  it("hands back the rendered file — content type, filename, and the actual bytes", async () => {
    const { order, document, cookie } = await customerWithDocument();
    // Render ahead of the request (the worker's job), through the same mocked
    // storage the endpoint reads from — "en" because a hintless request
    // resolves the default locale.
    const { render } = await requestDocumentRender(document.id, "en");
    await runDocumentRender({ renderId: render.id });

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/documents/${document.id}/pdf`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.headers["content-disposition"]).toBe(
      `attachment; filename="${document.documentNumber}.pdf"`,
    );
    expect(response.rawPayload.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(response.rawPayload.length).toBeGreaterThan(1000);
  });

  it("🔒 AC 5 — another customer's document and a nonexistent one are the same refusal", async () => {
    const victim = await customerWithDocument();
    const requester = await customerWithDocument();

    // Both requests are for documents under the REQUESTER's own order — one id
    // exists (on the victim's order), one never did.
    const crossCustomer = await app.inject({
      method: "GET",
      url: `/me/orders/${requester.order.id}/documents/${victim.document.id}/pdf`,
      headers: { cookie: requester.cookie },
    });
    const neverExisted = await app.inject({
      method: "GET",
      url: `/me/orders/${requester.order.id}/documents/never-such-a-document/pdf`,
      headers: { cookie: requester.cookie },
    });

    expect(crossCustomer.statusCode).toBe(404);
    expect(crossCustomer.statusCode).toBe(neverExisted.statusCode);
    expect(crossCustomer.json()).toEqual(neverExisted.json());

    // And the victim's ORDER id under the requester's session is the sibling
    // endpoints' own 404 — an order, not a document, is what is denied there.
    const crossOrder = await app.inject({
      method: "GET",
      url: `/me/orders/${victim.order.id}/documents/${victim.document.id}/pdf`,
      headers: { cookie: requester.cookie },
    });
    expect(crossOrder.statusCode).toBe(404);

    // Nothing rendered, nothing stored: a refused request must not queue work.
    expect(await prisma.legalDocumentRender.count()).toBe(0);
  });

  it("answers 401 without a session, like every route in this plugin", async () => {
    const { order, document } = await customerWithDocument();
    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/documents/${document.id}/pdf`,
    });
    expect(response.statusCode).toBe(401);
  });

  it("AC 7 — the queue being down is a 202 with a retryable state, not a 500", async () => {
    const { order, document, cookie } = await customerWithDocument();
    (invoiceRenderQueue.add as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("redis unreachable"),
    );

    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/documents/${document.id}/pdf`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(202);
    expect(response.json()).toMatchObject({ render: { status: "PENDING" } });
    // The row survives to be re-enqueued by the next request (the unstranding
    // path the integration suite proves).
    expect(await prisma.legalDocumentRender.count()).toBe(1);
  });

  it("AC 7 — a render that outlives the inline wait is a 202 carrying the state", async () => {
    const { order, document, cookie } = await customerWithDocument();
    // The queue mock accepts the job but no worker runs it, which is exactly
    // what a slow render looks like from the request's side: the wait burns
    // its budget against a PENDING row and answers with the state.
    const response = await app.inject({
      method: "GET",
      url: `/me/orders/${order.id}/documents/${document.id}/pdf`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(202);
    const body = response.json() as { render: { id: string; status: string } };
    expect(body.render.status).toBe("PENDING");
    expect(invoiceRenderQueue.add).toHaveBeenCalledWith(
      "render",
      { renderId: body.render.id },
      { jobId: body.render.id },
    );
  }, 15_000);
});
