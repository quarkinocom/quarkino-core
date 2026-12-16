import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeQueueMocks } from "../helpers/queue-mocks.js";
import { grantNotOnThisPath, memoryHeadObject } from "../helpers/storage.js";
import type { MediaStorage } from "../../src/lib/storage/media-storage.js";
import { composeFirstParty } from "../helpers/composition.js";

/**
 * The render lifecycle (T62.5, #316): rows, queue, storage, sweep — around
 * the pure renderer the `src/services/invoice/render/` suite already proves.
 *
 * Every case here uses a REAL issued document (the M40 issuance path), a
 * Persian instance (calendar + Tehran zone via settings), and an in-memory
 * storage — so what is asserted is the lifecycle, not the page.
 */
const mockQueues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);
Object.assign(mockQueues, makeQueueMocks());

const { prisma, resetDatabase } = await import("../helpers/db.js");
const { makeFiscalOrder, seedSellerIdentity } = await import("../helpers/fiscal.js");
const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
const { findOrderById } = await import("../../src/repositories/order/order.repository.js");
const { invoiceRenderQueue } = await import("../../src/lib/queue/queues.js");
const { requestDocumentRender, runDocumentRender, sweepExpiredRenders, RENDER_RETENTION_DAYS } =
  await import("../../src/services/invoice/render.service.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

function memoryStorage(objects: Map<string, Buffer>): MediaStorage {
  return {
    async put({ key, body }) {
      objects.set(key!, body);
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
    createUploadGrant: grantNotOnThisPath(),
    headObject: memoryHeadObject(objects),
  };
}

async function setSetting(key: string, value: string) {
  await prisma.setting.create({
    data: { key, group: "commerce", label: key, type: "SELECT", value },
  });
}

/** A real issued invoice on a Persian-calendar, Tehran-zone instance. */
async function issuedDocument(number = "ORD-7001") {
  await setSetting("reports_timezone", "Asia/Tehran");
  await setSetting("instance_calendar", "persian");
  const order = await makeFiscalOrder({
    number,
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
  const document = await prisma.$transaction((tx) => issueInvoiceForOrder(tx, reloaded!));
  return document!;
}

describe("the invoice render lifecycle (T62.5)", () => {
  beforeEach(async () => {
    await resetDatabase();
    await seedSellerIdentity();
    vi.clearAllMocks();
  });

  it("request → run → READY, with the receipt; asking again returns the same artefact", async () => {
    const document = await issuedDocument();
    const objects = new Map<string, Buffer>();

    const first = await requestDocumentRender(document.id, "fa");
    expect(first.queued).toBe(true);
    expect(first.render).toMatchObject({ status: "PENDING", locale: "fa", calendar: "persian" });
    expect(invoiceRenderQueue.add).toHaveBeenCalledWith(
      "render",
      { renderId: first.render.id },
      { jobId: first.render.id },
    );

    await runDocumentRender({ renderId: first.render.id }, memoryStorage(objects));

    const ready = await prisma.legalDocumentRender.findUniqueOrThrow({
      where: { id: first.render.id },
    });
    expect(ready.status).toBe("READY");
    expect(ready.storageKey).toBe(`invoices/${document.id}/fa-persian.pdf`);
    expect(ready.pdfSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(objects.get(ready.storageKey!)!.length).toBe(ready.sizeBytes);

    // Idempotent per projection: no second row, no second job.
    const again = await requestDocumentRender(document.id, "fa");
    expect(again.queued).toBe(false);
    expect(again.render.id).toBe(first.render.id);
    expect(await prisma.legalDocumentRender.count()).toBe(1);
  });

  it("AC 1 — a fresh render of the same document produces the same bytes", async () => {
    const document = await issuedDocument();
    const objects = new Map<string, Buffer>();

    const first = await requestDocumentRender(document.id, "fa");
    await runDocumentRender({ renderId: first.render.id }, memoryStorage(objects));
    const firstSha = (
      await prisma.legalDocumentRender.findUniqueOrThrow({ where: { id: first.render.id } })
    ).pdfSha256;

    // The sweep's scenario: the artefact and row are gone, somebody asks again.
    await prisma.legalDocumentRender.delete({ where: { id: first.render.id } });
    const second = await requestDocumentRender(document.id, "fa");
    await runDocumentRender({ renderId: second.render.id }, memoryStorage(objects));
    const secondSha = (
      await prisma.legalDocumentRender.findUniqueOrThrow({ where: { id: second.render.id } })
    ).pdfSha256;

    expect(secondSha).toBe(firstSha);
  });

  it("🔒 AC 2 — rendering leaves the document and its lines byte-identical", async () => {
    const document = await issuedDocument();
    const objects = new Map<string, Buffer>();

    // The SPECIFIC rows, whole, before — never a count (a count cannot see an
    // in-place edit, and other machinery writes these tables' neighbours).
    const documentBefore = await prisma.legalDocument.findMany({ orderBy: { id: "asc" } });
    const linesBefore = await prisma.legalDocumentLine.findMany({ orderBy: { id: "asc" } });

    const { render } = await requestDocumentRender(document.id, "fa");
    await runDocumentRender({ renderId: render.id }, memoryStorage(objects));

    expect(await prisma.legalDocument.findMany({ orderBy: { id: "asc" } })).toEqual(documentBefore);
    expect(await prisma.legalDocumentLine.findMany({ orderBy: { id: "asc" } })).toEqual(
      linesBefore,
    );
  });

  it("AC 7 — a failed render is a FAILED row with the reason, and asking again re-queues it", async () => {
    const document = await issuedDocument();
    const broken: MediaStorage = {
      ...memoryStorage(new Map()),
      async put() {
        throw new Error("object store unreachable");
      },
    };

    const { render } = await requestDocumentRender(document.id, "fa");
    await expect(runDocumentRender({ renderId: render.id }, broken)).rejects.toThrow(
      /object store unreachable/,
    );

    const failed = await prisma.legalDocumentRender.findUniqueOrThrow({ where: { id: render.id } });
    expect(failed.status).toBe("FAILED");
    expect(failed.error).toContain("object store unreachable");
    expect(failed.attemptCount).toBe(1);

    vi.clearAllMocks();
    const retry = await requestDocumentRender(document.id, "fa");
    expect(retry.queued).toBe(true);
    // The job that used its last attempt is kept a week under the same id, and
    // an `add` under it queues nothing: it is taken away before the add.
    expect(invoiceRenderQueue.remove).toHaveBeenCalledWith(render.id);
    expect(vi.mocked(invoiceRenderQueue.remove).mock.invocationCallOrder[0]!).toBeLessThan(
      vi.mocked(invoiceRenderQueue.add).mock.invocationCallOrder[0]!,
    );
    expect(retry.render).toMatchObject({ id: render.id, status: "PENDING", error: null });
  });

  it("a PENDING row whose enqueue was lost is re-enqueued by the next request, never stranded", async () => {
    const document = await issuedDocument();
    const { render } = await requestDocumentRender(document.id, "fa");
    vi.clearAllMocks();

    const again = await requestDocumentRender(document.id, "fa");
    expect(again.render.id).toBe(render.id);
    expect(again.queued).toBe(true);
    // Same jobId — while the first job still exists this collapses onto it;
    // after a lost enqueue it is what revives the row.
    expect(invoiceRenderQueue.add).toHaveBeenCalledWith(
      "render",
      { renderId: render.id },
      { jobId: render.id },
    );
  });

  it("the sweep deletes the artefact and the row past retention, and only those", async () => {
    const document = await issuedDocument();
    const objects = new Map<string, Buffer>();
    const storage = memoryStorage(objects);

    const old = await requestDocumentRender(document.id, "fa");
    await runDocumentRender({ renderId: old.render.id }, storage);
    const fresh = await requestDocumentRender(document.id, "en");
    await runDocumentRender({ renderId: fresh.render.id }, storage);
    expect(objects.size).toBe(2);

    // Age the first artefact past retention. Render rows are a cache, not a
    // fiscal record — they are writable, which is itself part of the design.
    const cutoffDays = RENDER_RETENTION_DAYS + 1;
    await prisma.legalDocumentRender.update({
      where: { id: old.render.id },
      data: { renderedAt: new Date(Date.now() - cutoffDays * 86_400_000) },
    });

    const removed = await sweepExpiredRenders(new Date(), storage);
    expect(removed).toBe(1);
    expect(
      await prisma.legalDocumentRender.findUnique({ where: { id: old.render.id } }),
    ).toBeNull();
    expect(objects.has(`invoices/${document.id}/fa-persian.pdf`)).toBe(false);
    // The fresh artefact and row survive.
    expect(
      await prisma.legalDocumentRender.findUnique({ where: { id: fresh.render.id } }),
    ).not.toBeNull();
    expect(objects.has(`invoices/${document.id}/en-persian.pdf`)).toBe(true);
  });
});
