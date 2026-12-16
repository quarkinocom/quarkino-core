import { prisma } from "../../database/prisma.js";
import { NotFoundError } from "../../utils/app-error.js";

/**
 * Accounting for every number in a series (M40 T40.4b).
 *
 * The requirement is not "the sequence has no holes" but "every hole has an
 * answer". This is what turns that into something a person can run: it walks a
 * series-period from its first number to its last and reports each one as
 * issued, voided, or — the finding it exists for — unaccounted.
 *
 * An unaccounted number is what an auditor reads as a deleted invoice, so the
 * command exits non-zero on one. An invariant nothing can check is not one.
 */

/** One number's standing in a series-period, as the audit sees it. */
export type NumberStanding = "issued" | "voided" | "unaccounted";

export interface SeriesAuditRow {
  number: number;
  standing: NumberStanding;
  /** The document's rendered number, or the void's reason. */
  detail: string | null;
}

export interface SeriesAuditResult {
  seriesKey: string;
  periodKey: string;
  first: number;
  last: number;
  issued: number;
  voided: number;
  /** Every number that is neither — the failure the audit exists to find. */
  unaccounted: number[];
  ok: boolean;
}

/**
 * Walks one series-period and accounts for every number in it (M40 T40.4b AC2).
 *
 * Runs as two set queries and a scan rather than a query per number, because a
 * series with fifty thousand invoices in it is ordinary and a per-number
 * round-trip would make the control too slow to run often enough to matter.
 */
export async function auditSeriesPeriod(
  seriesKey: string,
  periodKey: string,
): Promise<SeriesAuditResult> {
  const series = await prisma.numberingSeries.findUnique({
    where: { key: seriesKey },
    select: { id: true },
  });
  if (!series) throw new NotFoundError({ messageKey: "numbering.series_not_found" });

  const [documents, voids] = await Promise.all([
    prisma.legalDocument.findMany({
      where: { seriesId: series.id, periodKey },
      select: { number: true, documentNumber: true },
    }),
    prisma.numberVoid.findMany({
      where: { seriesId: series.id, periodKey },
      select: { number: true, reason: true },
    }),
  ]);

  const issued = new Map(documents.map((d) => [d.number, d.documentNumber]));
  const voided = new Map(voids.map((v) => [v.number, v.reason]));
  const used = [...issued.keys(), ...voided.keys()];
  if (used.length === 0) {
    return {
      seriesKey,
      periodKey,
      first: 0,
      last: 0,
      issued: 0,
      voided: 0,
      unaccounted: [],
      ok: true,
    };
  }

  // From the FIRST number actually used rather than from 1: a series migrated
  // from history (T40.4c) legitimately starts partway up, and reporting every
  // number below its first document as missing would bury the real finding.
  const first = Math.min(...used);
  const last = Math.max(...used);
  const unaccounted: number[] = [];
  for (let n = first; n <= last; n += 1) {
    if (!issued.has(n) && !voided.has(n)) unaccounted.push(n);
  }

  return {
    seriesKey,
    periodKey,
    first,
    last,
    issued: issued.size,
    voided: voided.size,
    unaccounted,
    ok: unaccounted.length === 0,
  };
}

/** Every period a series has documents or voids in, oldest first. */
export async function seriesPeriods(seriesKey: string): Promise<string[]> {
  const series = await prisma.numberingSeries.findUnique({
    where: { key: seriesKey },
    select: { id: true },
  });
  if (!series) throw new NotFoundError({ messageKey: "numbering.series_not_found" });

  const [documentPeriods, voidPeriods] = await Promise.all([
    prisma.legalDocument.findMany({
      where: { seriesId: series.id },
      select: { periodKey: true },
      distinct: ["periodKey"],
    }),
    prisma.numberVoid.findMany({
      where: { seriesId: series.id },
      select: { periodKey: true },
      distinct: ["periodKey"],
    }),
  ]);
  return [
    ...new Set([
      ...documentPeriods.map((p) => p.periodKey),
      ...voidPeriods.map((p) => p.periodKey),
    ]),
  ].sort();
}
