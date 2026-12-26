import { createHash } from "node:crypto";
import { prisma } from "../../database/prisma.js";
import type { LegalDocumentRender } from "../../generated/prisma/client.js";
import { privateLocation, storageForTarget } from "../../lib/storage/s3-storage.js";
import type { MediaStorage } from "../../lib/storage/media-storage.js";
import { logger } from "../../lib/logger.js";
import { findAssetById } from "../../repositories/media/asset.repository.js";
import { resolveSettingValue } from "../settings/setting-resolution.js";
import { invoiceRenderQueue } from "../../lib/queue/queues.js";
import { getInstanceCalendar, getReportTimeZone } from "../settings/report-settings.js";
import { getSiteName } from "../settings/site-identity.js";
import { defineErasureDischargeStep } from "../privacy/discharge-steps.js";
import { findDocumentById, type StoredDocument } from "./invoice.service.js";
import {
  renderLegalDocumentPdf,
  type RenderBranding,
  type RenderableDocument,
  type RenderableLine,
} from "./render/index.js";

/**
 * The render lifecycle around the pure renderer (T62.5, #316): rows, queue,
 * storage. This module is the boundary the renderer itself must never cross —
 * it holds the Prisma client, and everything under `render/` holds none
 * (AC 2, `render-writes.test.ts`).
 *
 * A render row is a CACHE with a receipt, keyed `(document, locale,
 * calendar)`. Asking twice returns one artefact; the sweep deletes old ones
 * freely because a re-render is byte-identical (AC 1 — `pdfSha256` is the
 * receipt that would surface it ever not being).
 *
 * Generation is queued (AC 7): the request path writes a PENDING row and
 * enqueues; the worker renders. A failure lands on the row as FAILED with the
 * diagnostic — visible to ops in the database and the logs — and a repeated
 * request re-queues it, which is the customer's "retryable state".
 *
 * Terminal failure is DELIBERATELY not a notification event (decided
 * 2026-09-04): the ops alerting surface for every worker in this codebase is
 * the error-level log stream, and this one follows suit — the worker marks
 * the log line terminal when the queue's attempts are spent, the FAILED row
 * keeps the exact reason for {@link RENDER_RETENTION_DAYS} days, and the
 * customer path stays retryable because a re-request re-queues. An event
 * would buy a faster page at the cost of a second alerting convention and a
 * registry another milestone owns mid-flight.
 */

/** How long a rendered artefact is kept before the sweep removes it. */
export const RENDER_RETENTION_DAYS = 90;

const RENDER_LOCALE_PATTERN = /^[a-z]{2}(?:-[A-Za-z0-9]{2,8})?$/;

export interface RequestRenderResult {
  render: LegalDocumentRender;
  /** True when this call created or re-queued the work. */
  queued: boolean;
  /**
   * True when the queue refused the job (AC 7's queue-down half). The row is
   * already PENDING — the durable fact — so the caller reports a retryable
   * state instead of an error, and the next request's re-enqueue recovers.
   */
  enqueueFailed?: boolean;
}

/**
 * A render RUNNING for longer than this lost its worker: a page takes seconds.
 * Nobody else ever moves such a row, so it is taken up as a failed one is.
 */
const ABANDONED_AFTER_MS = 10 * 60_000;
const abandoned = () =>
  ({
    status: "RUNNING",
    updatedAt: { lt: new Date(Date.now() - ABANDONED_AFTER_MS) },
  }) as const;
const isAbandoned = (render: { status: string; updatedAt: Date }) =>
  render.status === "RUNNING" && render.updatedAt.getTime() < Date.now() - ABANDONED_AFTER_MS;

/**
 * Ask for a document's PDF in one locale. Idempotent per projection key:
 * an existing READY/PENDING/RUNNING row is returned as-is; a FAILED one is
 * reset and re-queued.
 */
export async function requestDocumentRender(
  documentId: string,
  locale: string,
): Promise<RequestRenderResult> {
  // The page's language is the requester's; its CALENDAR is the instance's
  // (T62.2) — never derived from the locale. A Persian-reading customer of a
  // Gregorian shop gets Persian words around Gregorian dates.
  const safeLocale = RENDER_LOCALE_PATTERN.test(locale) ? locale : "en";
  const calendar = await getInstanceCalendar();

  const existing = await prisma.legalDocumentRender.findUnique({
    where: { documentId_locale_calendar: { documentId, locale: safeLocale, calendar } },
  });
  const revivable = existing !== null && (existing.status === "FAILED" || isAbandoned(existing));
  if (existing && !revivable && (existing.status === "READY" || existing.status === "RUNNING")) {
    return { render: existing, queued: false };
  }

  // 🔴 The revival of a FAILED render is a claim (#1082). Two requests arriving
  // together both read FAILED and both queued a job for one document. The write
  // carries the status it decided from, so only one of them revives the row —
  // and `runDocumentRender`, three lines down this same file, has claimed its
  // own start since it was written. This is that answer, applied one step
  // earlier.
  if (existing && revivable) {
    // Only one caller moves it — the other finds it already PENDING and falls
    // through to the same enqueue, which collapses on `jobId`. The count is not
    // read because it changes nothing: what is wanted is that the revival
    // happens once, not that this caller knows it was theirs.
    await prisma.legalDocumentRender.updateMany({
      where: { id: existing.id, OR: [{ status: "FAILED" }, abandoned()] },
      data: { status: "PENDING", error: null },
    });
  }
  const render =
    existing && revivable
      ? await prisma.legalDocumentRender.findUniqueOrThrow({ where: { id: existing.id } })
      : (existing ??
        (await prisma.legalDocumentRender.upsert({
          where: { documentId_locale_calendar: { documentId, locale: safeLocale, calendar } },
          create: { documentId, locale: safeLocale, calendar },
          update: {},
        })));
  // A PENDING row is re-enqueued too — keyed on the row id, so while its job
  // is still queued this collapses onto it, and when the first enqueue FAILED
  // (Redis down at request time) the retry is what un-strands the row.
  try {
    // A job that used its last attempt stays in the queue for a week, and an
    // `add` under its id is answered with it and queues nothing. It goes first,
    // or a failed page could not be asked for again until the week was over. A
    // job that is running is locked and stays.
    if (existing) await invoiceRenderQueue.remove(render.id);
    await invoiceRenderQueue.add("render", { renderId: render.id }, { jobId: render.id });
  } catch (error) {
    // Throwing here would turn a Redis outage into a broken download. Ops
    // sees the outage in this log, not in a silently parked row.
    logger.error(
      { err: error, renderId: render.id },
      "invoice render enqueue failed; row stays PENDING until the next request",
    );
    return { render, queued: false, enqueueFailed: true };
  }
  return { render, queued: true };
}

/** How long the download endpoint waits before answering with the state instead (D42.2's shape). */
export const RENDER_INLINE_WAIT_MS = 3_000;

/** How often the wait re-reads the row. Cheap: a primary-key read. */
const RENDER_POLL_INTERVAL_MS = 100;

/** A render is settled when it will not change again on its own. */
function isSettledRender(render: LegalDocumentRender): boolean {
  return render.status === "READY" || render.status === "FAILED";
}

/**
 * Wait up to {@link RENDER_INLINE_WAIT_MS} for a render to settle — the
 * `waitForTransferJob` shape, for the same reason: most invoices render well
 * inside the window, so the common case gets a file in one request, and the
 * slow case gets the state to retry on rather than a held-open connection.
 *
 * Returns the row either way — settled or not — so the caller decides what to
 * do with a render still running.
 */
export async function waitForDocumentRender(
  renderId: string,
  budgetMs: number = RENDER_INLINE_WAIT_MS,
  now: () => number = Date.now,
): Promise<LegalDocumentRender | null> {
  const deadline = now() + budgetMs;
  for (;;) {
    const render = await findRenderById(renderId);
    if (!render || isSettledRender(render)) return render;
    if (now() >= deadline) return render;
    await new Promise((resolve) => setTimeout(resolve, RENDER_POLL_INTERVAL_MS));
  }
}

export function findRenderById(id: string): Promise<LegalDocumentRender | null> {
  return prisma.legalDocumentRender.findUnique({ where: { id } });
}

/** The stored PDF's bytes, for the download path. */
export async function readRenderedPdf(
  render: LegalDocumentRender,
  /** A test's fake; otherwise the location the row recorded (#158). */
  storage?: MediaStorage,
): Promise<Buffer> {
  if (render.status !== "READY" || !render.storageKey) {
    throw new Error(`render ${render.id} has no artefact to read (status ${render.status})`);
  }
  return readObject(storage ?? storageForTarget(render.storageTarget), render.storageKey);
}

/** Read a stream fully — the artefact or the logo, fetched back out of storage. */
async function readObject(storage: MediaStorage, key: string): Promise<Buffer> {
  const object = await storage.getObject(key);
  const chunks: Buffer[] = [];
  for await (const chunk of object.body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as ArrayBufferLike));
  }
  return Buffer.concat(chunks);
}

export interface InvoiceRenderJob {
  renderId: string;
}

/**
 * Render one claimed row. Driveable directly by tests; the worker is a shell
 * around it (the transfer worker's shape).
 */
export async function runDocumentRender(
  data: InvoiceRenderJob,
  /** A test's fake; otherwise the private location, recorded on the row (#158). */
  injected?: MediaStorage,
): Promise<void> {
  // The claim: exactly one worker moves it to RUNNING. A second delivery of
  // the same job sees zero rows updated and walks away — the
  // `markTransferRunning` idiom, because two workers rendering one row would
  // both write the object and one would orphan the other's receipt.
  const claimed = await prisma.legalDocumentRender.updateMany({
    where: {
      id: data.renderId,
      OR: [{ status: { in: ["PENDING", "FAILED"] } }, abandoned()],
    },
    data: { status: "RUNNING", attemptCount: { increment: 1 } },
  });
  if (claimed.count === 0) {
    logger.warn({ renderId: data.renderId }, "invoice render already claimed or gone; skipping");
    return;
  }
  const render = await prisma.legalDocumentRender.findUnique({ where: { id: data.renderId } });
  if (!render) return;

  try {
    const document = await findDocumentById(render.documentId);
    if (!document) throw new Error(`legal document ${render.documentId} not found`);

    // Where the PDF goes, recorded beside its key: the active location moves
    // when a migration completes, and the download reads the row (#158).
    const location = privateLocation();
    const storage = injected ?? storageForTarget(location);
    const [timeZone, branding] = await Promise.all([getReportTimeZone(), loadBranding(injected)]);
    const { pdf } = await renderLegalDocumentPdf(
      await toRenderable(document),
      toRenderableLines(document),
      branding,
      { locale: render.locale, calendar: render.calendar, timeZone },
    );

    const storageKey = `invoices/${render.documentId}/${render.locale}-${render.calendar}.pdf`;
    await storage.put({ key: storageKey, body: pdf, contentType: "application/pdf" });
    await prisma.legalDocumentRender.update({
      where: { id: render.id },
      data: {
        status: "READY",
        storageKey,
        storageTarget: location,
        sizeBytes: pdf.length,
        pdfSha256: createHash("sha256").update(pdf).digest("hex"),
        renderedAt: new Date(),
        error: null,
      },
    });
  } catch (error) {
    // The row carries the reason (ops sees FAILED in the grid and the logs);
    // the rethrow hands retry/backoff to the queue, and the claim above
    // accepts FAILED so the retry can take it again.
    await prisma.legalDocumentRender.update({
      where: { id: render.id },
      data: { status: "FAILED", error: String(error).slice(0, 2000) },
    });
    throw error;
  }
}

/**
 * Delete renders past retention — object first, row second, so a crash
 * between the two leaves a row pointing at nothing rather than an orphan
 * object nothing will ever list again.
 */
export async function sweepExpiredRenders(
  now: Date = new Date(),
  /** A test's fake; otherwise each row's own location (#158). */
  storage?: MediaStorage,
): Promise<number> {
  const cutoff = new Date(now.getTime() - RENDER_RETENTION_DAYS * 86_400_000);
  const expired = await prisma.legalDocumentRender.findMany({
    where: {
      OR: [
        { status: "READY", renderedAt: { lt: cutoff } },
        // A FAILED row nobody re-requested for a whole retention window is a
        // stale diagnostic, not a pending task.
        { status: "FAILED", updatedAt: { lt: cutoff } },
      ],
    },
    take: 500,
  });
  for (const render of expired) {
    if (render.storageKey) {
      await (storage ?? storageForTarget(render.storageTarget)).delete(render.storageKey);
    }
    await prisma.legalDocumentRender.delete({ where: { id: render.id } });
  }
  return expired.length;
}

/**
 * Take a document's rendered pages away, the files first: a page holds the
 * buyer's name and address, and a file whose row is gone is one nothing finds
 * again. For the erasure that is about to take the document itself.
 */
export async function removeDocumentRenders(
  documentId: string,
  /** A test's fake; otherwise each row's own location (#158). */
  storage?: MediaStorage,
): Promise<void> {
  const renders = await prisma.legalDocumentRender.findMany({
    where: { documentId },
    select: { id: true, storageKey: true, storageTarget: true },
  });
  for (const render of renders) {
    if (render.storageKey) {
      await (storage ?? storageForTarget(render.storageTarget)).delete(render.storageKey);
    }
    await prisma.legalDocumentRender.deleteMany({ where: { id: render.id } });
  }
}

/**
 * What carrying out a postponed erasure asks of the rendered pages (B8): the
 * kernel runs it before it deletes the document, whether commerce is enabled
 * or not, since the pages are there either way.
 */
export const documentRendersRemoved = defineErasureDischargeStep({
  key: "commerce.document_renders",
  description:
    "Removes the rendered pages of the document, files first: they hold its buyer's name, and " +
    "the document cannot go while they point at it.",
  run: (legalDocumentId) => removeDocumentRenders(legalDocumentId),
});

/** The instance's name and logo, decoration-tolerant: a broken logo renders no logo. */
async function loadBranding(storage?: MediaStorage): Promise<RenderBranding> {
  const siteName = await getSiteName();
  try {
    const row = await resolveSettingValue("logo");
    const logoId = typeof row === "string" ? row : null;
    if (!logoId) return { siteName, logo: null };
    const asset = await findAssetById(logoId);
    if (!asset || asset.kind !== "IMAGE") return { siteName, logo: null };
    return {
      siteName,
      // The logo is an ASSET: read from the location its row names, like
      // every other asset (#158) — it used to be read from the default bucket.
      logo: {
        bytes: await readObject(storage ?? storageForTarget(asset.storageTarget), asset.storageKey),
        mime: asset.mimeType,
      },
    };
  } catch (error) {
    logger.warn({ err: error }, "invoice logo unavailable; rendering the neutral header");
    return { siteName, logo: null };
  }
}

async function toRenderable(document: StoredDocument): Promise<RenderableDocument> {
  let reversesDocumentNumber: string | null = null;
  if (document.reversesDocumentId) {
    // Addressed through the shared order (#688 form 2): a credit note and the
    // invoice it reverses always belong to one order, so the read encodes the
    // invariant instead of reaching across the instance by bare id.
    const reversed = await prisma.legalDocument.findFirst({
      where: { id: document.reversesDocumentId, orderId: document.orderId },
      select: { documentNumber: true },
    });
    reversesDocumentNumber = reversed?.documentNumber ?? null;
  }
  return {
    kind: document.kind,
    documentNumber: document.documentNumber,
    issuedAt: document.issuedAt,
    effectiveAt: document.effectiveAt,
    dueAt: document.dueAt,
    sellerLegalName: document.sellerLegalName,
    sellerVatNumber: document.sellerVatNumber,
    sellerRegistrationNumber: document.sellerRegistrationNumber,
    sellerAddress: document.sellerAddress,
    buyerName: document.buyerName,
    buyerEmail: document.buyerEmail,
    buyerPhone: document.buyerPhone,
    buyerVatNumber: document.buyerVatNumber,
    buyerAddress: document.buyerAddress,
    buyerPostalCode: document.buyerPostalCode,
    buyerCity: document.buyerCity,
    buyerCountryCode: document.buyerCountryCode,
    currency: document.currency,
    netMinor: document.netMinor,
    taxMinor: document.taxMinor,
    grossMinor: document.grossMinor,
    discountMinor: document.discountMinor,
    shippingMinor: document.shippingMinor,
    taxBreakdown: document.taxBreakdown,
    reverseCharge: document.reverseCharge,
    taxNoteKey: document.taxNoteKey,
    reasonKey: document.reasonKey,
    reasonNote: document.reasonNote,
    paymentReference: document.paymentReference,
    contentHash: document.contentHash,
    reversesDocumentNumber,
  };
}

function toRenderableLines(document: StoredDocument): RenderableLine[] {
  return document.lines.map((line) => ({
    sortOrder: line.sortOrder,
    title: line.title,
    reference: line.reference,
    quantity: line.quantity,
    unit: line.unit,
    unitPriceMinor: line.unitPriceMinor,
    netMinor: line.netMinor,
  }));
}
