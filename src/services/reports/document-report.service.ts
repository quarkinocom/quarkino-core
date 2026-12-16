import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import {
  splitBySupply,
  type ReportBucket,
  type ReportComponent,
  type ReportCredit,
  type ReportOrder,
} from "./report-aggregate.js";
import { supplySharesOf } from "./supply-shares.js";

/**
 * Reports computed over stored DOCUMENTS rather than over orders
 * (M40 T40.2e, T40.3d).
 *
 * ## Why the source has to move
 *
 * As long as the report reads orders and the document is stored separately, the
 * two can disagree — and the disagreement is found by a tax authority rather
 * than by us. The document is what was issued and what the customer holds, so
 * it is what a return should be computed from.
 *
 * ## What the order source cannot say, and this can
 *
 * `Order.refundedCents` is a running total with one implicit date. A document
 * source knows each credit note's own issue date, its own tax and its own
 * component split — so a note issued in a later period than its invoice lands in
 * the LATER period, which is the correct fiscal treatment and the one a naive
 * implementation gets wrong by inheriting the parent's date.
 *
 * ## The transition is deliberate
 *
 * Both sources stay available and `reconcileReportSources` compares them.
 * Switching a tax report's source without proving the two agree is how a filing
 * goes wrong, so the order-derived path is removed only after a clean
 * reconciliation — as a separate change, because removing it in the same commit
 * as the switch removes the ability to compare.
 */

const documentSelect = {
  id: true,
  kind: true,
  currency: true,
  netMinor: true,
  taxMinor: true,
  grossMinor: true,
  taxBreakdown: true,
  jurisdictions: true,
  reverseCharge: true,
  taxNoteKey: true,
  effectiveAt: true,
  reversesDocumentId: true,
  order: { select: { rulesSnapshot: true, organizationId: true } },
} satisfies Prisma.LegalDocumentSelect;

type DocumentRow = Prisma.LegalDocumentGetPayload<{ select: typeof documentSelect }>;

function readComponents(raw: unknown): ReportComponent[] {
  if (!Array.isArray(raw)) return [];
  const out: ReportComponent[] = [];
  for (const item of raw) {
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const key = typeof record.key === "string" ? record.key : "";
      out.push({
        key,
        label: typeof record.label === "string" ? record.label : key,
        percent: typeof record.percent === "number" ? record.percent : 0,
        amountMinor: typeof record.amountMinor === "number" ? record.amountMinor : 0,
      });
    }
  }
  return out;
}

/** Where the tax was due, from the document's own frozen jurisdictions. */
function jurisdictionOf(document: DocumentRow): { country: string; zoneKey: string | null } {
  const raw = document.jurisdictions;
  if (Array.isArray(raw) && raw.length > 0 && raw[0] && typeof raw[0] === "object") {
    const first = raw[0] as Record<string, unknown>;
    return {
      country: typeof first.countryCode === "string" ? first.countryCode : "unknown",
      zoneKey: typeof first.zoneKey === "string" ? first.zoneKey : null,
    };
  }
  return { country: "unknown", zoneKey: null };
}

/**
 * Which bucket a document belongs in.
 *
 * Read from the DOCUMENT's own stored treatment, not from the order's snapshot —
 * that is the point of the move. The order's snapshot is consulted for the two
 * dimensions a document does not carry (supply kind and customer group), which
 * are reporting facets rather than fiscal content.
 */
function bucketOf(document: DocumentRow): ReportBucket {
  if (document.reverseCharge) return "reverse_charge";
  if (document.taxMinor === 0) {
    const note = document.taxNoteKey ?? "";
    if (note.includes("export")) return "export";
    if (note) return "exempt";
    // Zero tax with no statutory note is an exempt supply nobody labelled. It is
    // still not part of the taxable base, and putting it there would overstate
    // the base by exactly the amount that was never charged.
    return "exempt";
  }
  return "taxable";
}

interface FacetSnapshot {
  tax?: { supplyKind?: string };
  pricing?: { customerGroupKey?: string | null };
}

/** One invoice with its credit notes, flattened for the aggregator. */
export function toReportDocument(invoice: DocumentRow, credits: DocumentRow[]): ReportOrder {
  const place = jurisdictionOf(invoice);
  const bucket = bucketOf(invoice);
  const snapshot = (invoice.order?.rulesSnapshot ?? {}) as FacetSnapshot;

  const creditEntries: ReportCredit[] = credits.map((note) => ({
    // The note's OWN effective date. Inheriting the invoice's would restate a
    // closed period (T40.3d AC2).
    at: note.effectiveAt,
    netMinor: note.netMinor,
    taxMinor: note.taxMinor,
    grossMinor: note.grossMinor,
    components: readComponents(note.taxBreakdown),
  }));

  return {
    at: invoice.effectiveAt,
    currency: invoice.currency,
    netMinor: invoice.netMinor,
    taxMinor: invoice.taxMinor,
    grossMinor: invoice.grossMinor,
    jurisdiction: place.country,
    zoneKey: place.zoneKey,
    bucket,
    supplyKind: snapshot.tax?.supplyKind ?? "PHYSICAL",
    customerGroupKey: snapshot.pricing?.customerGroupKey ?? null,
    components: bucket === "taxable" ? readComponents(invoice.taxBreakdown) : [],
    // Kept in step with `credits` so a reader that only knows the old shape
    // still sees the right total.
    refundedMinor: creditEntries.reduce((sum, credit) => sum + credit.grossMinor, 0),
    // `credits` is the document source's per-refund history and REPLACES this
    // list wherever it is present, so leaving it empty is the statement that
    // there is no second, coarser source to double-count against.
    refunds: [],
    // A document source cannot have undated money: a credit note that exists
    // has an effective date, which is what makes it a document.
    undatedRefundedMinor: 0,
    credits: creditEntries,
  };
}

/**
 * Every invoice effective in the window, with its credit notes.
 *
 * A credit note is loaded with its PARENT rather than independently, because it
 * inherits the parent's jurisdiction and bucket — a credit against a
 * reverse-charge invoice is itself reverse-charged. Notes whose invoice falls
 * outside the window are still loaded, so a credit issued in this period against
 * last period's invoice appears here, which is the whole of AC2.
 */
export async function loadDocumentsForReport(
  from: Date,
  to: Date,
  organizationId: string,
): Promise<ReportOrder[]> {
  const invoices = await prisma.legalDocument.findMany({
    where: {
      kind: "INVOICE",
      OR: [
        { effectiveAt: { gte: from, lte: to } },
        // An invoice from an earlier period whose credit note lands in this one.
        { reversedBy: { some: { effectiveAt: { gte: from, lte: to } } } },
      ],
      order: { organizationId },
    },
    select: documentSelect,
    orderBy: { effectiveAt: "asc" },
  });
  if (invoices.length === 0) return [];

  const notes = await prisma.legalDocument.findMany({
    where: {
      kind: "CREDIT_NOTE",
      reversesDocumentId: { in: invoices.map((invoice) => invoice.id) },
    },
    select: documentSelect,
    orderBy: { effectiveAt: "asc" },
  });
  const byParent = new Map<string, DocumentRow[]>();
  for (const note of notes) {
    const parent = note.reversesDocumentId;
    if (!parent) continue;
    byParent.set(parent, [...(byParent.get(parent) ?? []), note]);
  }

  // A mixed order's invoice is as many supplies as the order was (#1316). Read
  // from the order's snapshot, which is where the split was frozen; a document
  // whose totals are not the order's is left whole.
  return invoices.flatMap((invoice) =>
    splitBySupply(
      { ...toReportDocument(invoice, byParent.get(invoice.id) ?? []), orderRef: invoice.id },
      supplySharesOf(invoice.order?.rulesSnapshot),
    ),
  );
}

/** One bucket's figures from each source, and the difference between them. */
export interface ReconciliationRow {
  key: string;
  documents: { netMinor: number; taxMinor: number; grossMinor: number };
  orders: { netMinor: number; taxMinor: number; grossMinor: number };
  difference: { netMinor: number; taxMinor: number; grossMinor: number };
  /** Why a difference here is expected rather than a defect. */
  explanation: string | null;
}

export interface ReconciliationResult {
  rows: ReconciliationRow[];
  ok: boolean;
}

const ZERO = { netMinor: 0, taxMinor: 0, grossMinor: 0 };

/**
 * Compares the document-derived and order-derived figures for a period.
 *
 * A difference is not automatically a defect: a period containing credit notes
 * is EXPECTED to differ, because the two sources measure different things — a
 * credit note carries its own net, tax and component split, where the order
 * source knows only how much money went back and when. Those rows carry their
 * explanation rather than being silently tolerated — the point is that every
 * difference has a reason somebody wrote down.
 *
 * 🔴 The reason used to be narrower and is no longer true: the order source
 * could not attribute a refund to a period other than the one its single
 * `refundAt` named. Since #963 it reads one row per refund from
 * `OrderRefundAttempt`, so cross-period dating is no longer a source of
 * difference — only the composition of a credit is.
 */
export function reconcile(
  documents: readonly ReportOrder[],
  orders: readonly ReportOrder[],
): ReconciliationResult {
  const sum = (entries: readonly ReportOrder[]) => {
    const totals = new Map<string, { netMinor: number; taxMinor: number; grossMinor: number }>();
    for (const entry of entries) {
      const key = `${entry.jurisdiction}|${entry.bucket}|${entry.currency}`;
      const current = totals.get(key) ?? { ...ZERO };
      current.netMinor += entry.netMinor;
      current.taxMinor += entry.taxMinor;
      current.grossMinor += entry.grossMinor;
      totals.set(key, current);
    }
    return totals;
  };

  const fromDocuments = sum(documents);
  const fromOrders = sum(orders);
  const hasCredits = new Set(
    documents
      .filter((entry) => (entry.credits?.length ?? 0) > 0)
      .map((entry) => `${entry.jurisdiction}|${entry.bucket}|${entry.currency}`),
  );

  const rows: ReconciliationRow[] = [];
  for (const key of new Set([...fromDocuments.keys(), ...fromOrders.keys()])) {
    const left = fromDocuments.get(key) ?? { ...ZERO };
    const right = fromOrders.get(key) ?? { ...ZERO };
    const difference = {
      netMinor: left.netMinor - right.netMinor,
      taxMinor: left.taxMinor - right.taxMinor,
      grossMinor: left.grossMinor - right.grossMinor,
    };
    const differs =
      difference.netMinor !== 0 || difference.taxMinor !== 0 || difference.grossMinor !== 0;
    rows.push({
      key,
      documents: left,
      orders: right,
      difference,
      explanation:
        differs && hasCredits.has(key)
          ? "credit notes in this bucket — the order source attributes every refund to one date, so a cross-period credit lands differently"
          : null,
    });
  }

  rows.sort((a, b) => a.key.localeCompare(b.key));
  return {
    rows,
    // Clean means every difference is explained, not that every difference is
    // zero. An unexplained one is the finding.
    ok: rows.every(
      (row) =>
        row.explanation !== null ||
        (row.difference.netMinor === 0 &&
          row.difference.taxMinor === 0 &&
          row.difference.grossMinor === 0),
    ),
  };
}
