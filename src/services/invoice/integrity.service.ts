import { prisma } from "../../database/prisma.js";
import { canonicalDocument, hashDocument } from "./document-hash.js";

/**
 * Verifying that a stored document still says what it was issued saying
 * (M40 T40.2c).
 *
 * Immutability is enforced by triggers, so the ordinary edit is impossible. What
 * this catches is what a trigger cannot: a write made with the trigger disabled,
 * a restore from a doctored backup, or corruption. Tamper EVIDENCE rather than
 * tamper prevention — the two are different controls and a fiscal archive needs
 * both.
 *
 * Each document is re-hashed under the version IT was issued with, never under
 * the current one, which is what lets the field list grow without invalidating
 * everything already issued.
 */

/** One document's verdict. */
export interface IntegrityRow {
  id: string;
  documentNumber: string;
  ok: boolean;
  storedHash: string;
  computedHash: string;
}

export interface IntegrityResult {
  checked: number;
  failed: IntegrityRow[];
  ok: boolean;
}

/** The columns the hash covers, read back in the shape it was computed over. */
const DOCUMENT_SELECT = {
  id: true,
  kind: true,
  documentNumber: true,
  periodKey: true,
  number: true,
  issuedAt: true,
  effectiveAt: true,
  documentedAt: true,
  dueAt: true,
  paymentTermDays: true,
  sellerLegalName: true,
  sellerVatNumber: true,
  sellerRegistrationNumber: true,
  sellerAddress: true,
  sellerPostalCode: true,
  sellerCity: true,
  sellerCountryCode: true,
  sellerPhone: true,
  sellerGoverningLaw: true,
  buyerName: true,
  buyerEmail: true,
  buyerPhone: true,
  buyerVatNumber: true,
  buyerAddress: true,
  buyerPostalCode: true,
  buyerCity: true,
  buyerCountryCode: true,
  currency: true,
  netMinor: true,
  taxMinor: true,
  grossMinor: true,
  discountMinor: true,
  shippingMinor: true,
  taxBreakdown: true,
  jurisdictions: true,
  reverseCharge: true,
  taxNoteKey: true,
  reversesDocumentId: true,
  reasonKey: true,
  reasonNote: true,
  paymentReference: true,
  contentHash: true,
  hashVersion: true,
  lines: {
    select: {
      sortOrder: true,
      title: true,
      reference: true,
      quantity: true,
      unit: true,
      unitPriceMinor: true,
      discountMinor: true,
      netMinor: true,
      taxMinor: true,
      grossMinor: true,
      taxClassKey: true,
      taxPercentBasis: true,
      kind: true,
      reversesLineId: true,
    },
    orderBy: { sortOrder: "asc" },
  },
} as const;

/** Recomputes one document's digest and compares it to the stored one. */
export function verifyDocument(document: {
  contentHash: string;
  hashVersion: number;
  lines: Record<string, unknown>[];
  [field: string]: unknown;
}): { ok: boolean; computedHash: string } {
  const { lines, ...fields } = document;
  const computedHash = hashDocument(fields, lines, document.hashVersion);
  return { ok: computedHash === document.contentHash, computedHash };
}

/**
 * Walks the archive, or a slice of it, and reports every document whose stored
 * digest no longer matches its content.
 *
 * Paged rather than loaded whole: the table this runs over grows for the life of
 * the business, and a control that stops fitting in memory is a control that
 * stops being run.
 */
export async function verifyDocuments(
  options: { from?: Date; to?: Date; pageSize?: number } = {},
): Promise<IntegrityResult> {
  const pageSize = options.pageSize ?? 500;
  const where = {
    ...(options.from || options.to
      ? {
          issuedAt: {
            ...(options.from ? { gte: options.from } : {}),
            ...(options.to ? { lte: options.to } : {}),
          },
        }
      : {}),
  };

  const failed: IntegrityRow[] = [];
  let checked = 0;
  let cursor: string | undefined;

  for (;;) {
    const page = await prisma.legalDocument.findMany({
      where,
      select: DOCUMENT_SELECT,
      orderBy: { id: "asc" },
      take: pageSize,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;

    for (const row of page) {
      checked += 1;
      const { id, ...rest } = row;
      const verdict = verifyDocument(rest);
      if (!verdict.ok) {
        failed.push({
          id,
          documentNumber: row.documentNumber,
          ok: false,
          storedHash: row.contentHash,
          computedHash: verdict.computedHash,
        });
      }
    }
    cursor = page[page.length - 1]?.id;
    if (page.length < pageSize) break;
  }

  return { checked, failed, ok: failed.length === 0 };
}

/** The canonical text one document hashes to, for showing an auditor the work. */
export async function canonicalTextFor(id: string): Promise<string | null> {
  const row = await prisma.legalDocument.findUnique({ where: { id }, select: DOCUMENT_SELECT });
  if (!row) return null;
  const { lines, ...fields } = row;
  return canonicalDocument(fields, lines, row.hashVersion);
}
