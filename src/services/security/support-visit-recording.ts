import { personalData } from "../privacy/personal-data.js";

/**
 * What support SAW (M64 T64.3, #171, D64.3).
 *
 * ## Two records, two lifetimes, and the asymmetry IS the design
 *
 * `SupportVisitStat` counts and keeps forever; `SupportVisitRead` names a
 * record and expires. That is not a compromise between recording and not
 * recording — it is the shape this project already chose for exactly this
 * trade, in `EntryVisit` / `EntryVisitDaily`, whose own declarations say so:
 * the evidence a read happened is short-lived, and how many reads there were is
 * permanent. Applied here to a second subject.
 *
 * ## 🔴 The declared set is ONE rule, and that is the finding
 *
 * The owner named three surfaces: anything `personal-data.ts` classifies as
 * personal, case documents, and order history carrying addresses. The last two
 * turned out to be instances of the first — `Case`, `CaseDocument`, `Order` and
 * `Address` every one declares `holds: "personal"` — so the set collapsed into
 * a single classification test with no named members at all.
 *
 * That is what makes AC 9 free rather than a promise: a model declared personal
 * by a milestone written next year is covered **the day it declares it**, with
 * no edit here, because there is no list here to edit. `structural` in
 * `support-visit-recording.test.ts` asserts that this file names no model — the
 * moment somebody adds "…and also `Foo`", the set stops being a classification
 * and starts being a feature list, which is the drift R64.2 is about.
 *
 * ## 🔒 What is stored, and what is refused
 *
 * The fact of the read and its target: a model name, a row id, the route. Never
 * the payload, never a field, never a value. A log that copied the data it
 * protects would be a second breach surface — held longer than the record and
 * read by a wider group.
 *
 * ## Off the critical path (AC 8), and the corollary
 *
 * Reads accumulate in memory during the request and are written after the
 * response has gone out. A failure to record must not fail the read: an
 * operator's support session must not break because a table is slow.
 *
 * **The corollary is stated because it is the cost of that choice.** A
 * recording that can silently fail is one a reviewer must not treat as
 * complete, and the view says so — `SupportVisitDetail.recording` already
 * carries what is and is not recorded, and `readsRecorded` is best-effort in
 * exactly the way an audit row is not.
 */

/** One read, as it is remembered until the response has gone out. */
export interface WitnessedRead {
  model: string;
  recordId: string | null;
}

/** Everything one request saw, accumulated in memory. */
export interface VisitReadBuffer {
  visitId: string;
  subjectUserId: string | null;
  route: string;
  /** Every row read, personal or not — the counters need the denominator. */
  total: number;
  models: Set<string>;
  /** Only the personal ones. These become rows; the rest become numbers. */
  personal: WitnessedRead[];
}

/**
 * Is a read of this model recorded as a ROW?
 *
 * The whole declared set, and it names no model. See the header.
 */
export function isRecordedRead(model: string): boolean {
  return personalData()[model]?.holds === "personal";
}

/**
 * The row id a read result names, when it names one.
 *
 * Prisma hands back whatever the caller selected, so an `id` is present far
 * more often than not and its absence is ordinary rather than an error — a
 * `count`, a `groupBy`, or a `select` that asked for two columns. The row is
 * still worth writing without it: "this visit read customers" is most of the
 * answer even when which customers is unavailable.
 */
export function idsFrom(result: unknown): (string | null)[] {
  const one = (row: unknown): string | null => {
    if (typeof row !== "object" || row === null) return null;
    const id = (row as { id?: unknown }).id;
    return typeof id === "string" ? id : null;
  };
  if (Array.isArray(result)) return result.map(one);
  const single = one(result);
  return single === null && (typeof result !== "object" || result === null) ? [] : [single];
}

/**
 * Remember what this operation read.
 *
 * Called from the Prisma extension, which is the only layer that knows which
 * MODEL answered a request. A route list would have been the alternative, and
 * it is the one AC 9 forbids: it would need editing every time a surface
 * learned to read a new table.
 */
export function witnessRead(buffer: VisitReadBuffer, model: string, result: unknown): void {
  const ids = idsFrom(result);
  if (ids.length === 0) return;
  buffer.total += ids.length;
  buffer.models.add(model);
  if (!isRecordedRead(model)) return;
  for (const recordId of ids) buffer.personal.push({ model, recordId });
}

/**
 * Write what the request saw, after the response has gone out.
 *
 * Never throws. A failure here loses a recording and nothing else — the read
 * the operator made has already succeeded and been answered, and unwinding it
 * now would be a support session broken by its own observability.
 */
export async function flushVisitReads(buffer: VisitReadBuffer): Promise<void> {
  if (buffer.total === 0) return;
  const at = new Date();
  try {
    // Imported here rather than at the top, and it is a real cycle rather than
    // a style choice: `database/prisma.ts` imports the witness above so the
    // extension can call it, so this module must not import the client while it
    // is still initialising. Everything above this line is pure by design.
    const { prisma } = await import("../../database/prisma.js");
    await prisma.$transaction([
      prisma.supportVisitStat.upsert({
        where: { visitId: buffer.visitId },
        create: {
          visitId: buffer.visitId,
          recordsRead: buffer.total,
          personalRecordsRead: buffer.personal.length,
          models: [...buffer.models],
          requestCount: 1,
          firstAt: at,
          lastAt: at,
        },
        update: {
          recordsRead: { increment: buffer.total },
          personalRecordsRead: { increment: buffer.personal.length },
          // Appended, never merged. A distinct count cannot be combined across
          // two requests without reading the row back first, and a
          // read-modify-write on a row two concurrent requests are updating
          // loses one of them — silently, and in the direction that under-reports.
          models: { push: [...buffer.models] },
          requestCount: { increment: 1 },
          lastAt: at,
        },
      }),
      prisma.supportVisitRead.createMany({
        data: buffer.personal.map((read) => ({
          visitId: buffer.visitId,
          subjectUserId: buffer.subjectUserId,
          model: read.model,
          recordId: read.recordId,
          route: buffer.route,
          at,
        })),
      }),
    ]);
  } catch {
    // Deliberately silent at this layer. The caller logs; see AC 8.
  }
}
