import { prisma } from "../../database/prisma.js";
import { logger } from "../../lib/logger.js";
import { erasureDischargeSteps } from "./discharge-steps.js";
import { tombstoneEmail } from "./erasure.service.js";

/**
 * Carrying out an erasure a retention obligation postponed (M40, GDPR Art. 17).
 *
 * ## What this is the other half of
 *
 * `eraseUserData` keeps a fiscal document and RECORDS that somebody asked for
 * it to go. This is what happens when the legal basis for keeping it expires:
 * the document is deleted in full — not scrubbed, not anonymised — and the
 * request is discharged.
 *
 * Deleting rather than anonymising is the settled answer, not a shortcut. A
 * scrubbed invoice is a document that no longer satisfies the statute it exists
 * to satisfy: the buyer identity is mandatory content under Art. 226(5), not
 * incidental metadata. So while the obligation stands the document is kept
 * whole, and when it lapses the document goes whole.
 *
 * ## Why this is NOT a purge job
 *
 * `retention/registry.ts` refuses a purge job on a `retained` model at module
 * load, and it only knows age windows over a column. Both refusals are correct
 * and neither fits: what deletes a document here is not a clock over its own
 * age but a RECORDED OBLIGATION coming due, on a date frozen per row at the
 * moment the request was made. `LegalDocument` stays classified `retained` —
 * no scheduled sweep may touch one — and this is a different thing wearing a
 * different name.
 *
 * ## The date on the record governs
 *
 * Never the current setting. An operator who shortens the retention period
 * afterwards must not be able to bring somebody's document forward, and one who
 * lengthens it must not be able to push an accepted request away. The subject
 * was told a date; that date is the contract.
 */

export interface DischargeResult {
  /** Requests that were due and free to be carried out when the run started. */
  due: number;
  /** Requests carried out: the document deleted and the record closed. */
  discharged: number;
  /** Document numbers removed, for the operator's report and the audit trail. */
  documentNumbers: string[];
}

/** What is due but not yet carried out, oldest obligation first. */
export function listDueErasures(asOf: Date = new Date()) {
  return prisma.pendingErasure.findMany({
    where: { dischargedAt: null, executableAt: { lte: asOf } },
    // A credit note before the invoice it reverses, which its key holds.
    orderBy: [
      { legalDocument: { reversesDocumentId: { sort: "desc", nulls: "last" } } },
      { executableAt: "asc" },
    ],
  });
}

/**
 * What holds a document by its key: nothing, a credit note whose own date has
 * not come (the invoice waits for it, and that is nobody's failure), or one
 * that should have gone already.
 */
async function heldBy(documentId: string, asOf: Date): Promise<"nothing" | "later" | "stuck"> {
  const credits = await prisma.legalDocument.findMany({
    where: { reversesDocumentId: documentId },
    select: {
      pendingErasures: {
        where: { dischargedAt: null, executableAt: { gt: asOf } },
        select: { id: true },
      },
    },
  });
  if (credits.length === 0) return "nothing";
  return credits.every((credit) => credit.pendingErasures.length > 0) ? "later" : "stuck";
}

/** Every request still blocked, with the date it comes due. */
export function listPendingErasures(userId: string) {
  return prisma.pendingErasure.findMany({
    where: { userId, dischargedAt: null },
    orderBy: { executableAt: "asc" },
  });
}

/**
 * Carries out every erasure whose retention has lapsed.
 *
 * One transaction per request rather than one for all of them: a document that
 * cannot be deleted — a credit note still pointing at it, say — must not stop
 * every other subject's request from being honoured. The failure is logged and
 * the run continues.
 */
export async function dischargeDueErasures(asOf: Date = new Date()): Promise<DischargeResult> {
  // Read first, so a process with nothing composed is refused by name rather
  // than leaving every request pending.
  const steps = erasureDischargeSteps();
  const due = await listDueErasures(asOf);
  const documentNumbers: string[] = [];
  let discharged = 0;
  let waiting = 0;

  for (const request of due) {
    // Re-read the date from the ROW inside the loop rather than trusting the
    // query: this is the assertion that a setting changed mid-run cannot bring
    // a document forward.
    if (request.executableAt.getTime() > asOf.getTime()) continue;

    try {
      const held = request.legalDocumentId
        ? await heldBy(request.legalDocumentId, asOf)
        : "nothing";
      if (held === "later") {
        waiting += 1;
        continue;
      }
      if (held === "stuck") throw new Error("a credit note still holds the document");
      // What the units made from the document and keep elsewhere goes before
      // it: a rendered page holds it by a RESTRICT key and holds its buyer's
      // name and address.
      if (request.legalDocumentId) {
        for (const step of steps) await step.run(request.legalDocumentId);
      }
      await prisma.$transaction(async (tx) => {
        // DISCHARGE FIRST, delete second, and the order is forced rather than
        // stylistic: `pending_erasures.legal_document_id` is RESTRICT, which is
        // what stops any other path removing a document that still carries an
        // unhonoured request. Releasing the link here is this path saying "the
        // request is being honoured now" — and it is the only thing that makes
        // the delete below legal.
        await tx.pendingErasure.update({
          where: { id: request.id },
          data: {
            dischargedAt: asOf,
            // The link goes with the document; the NUMBER stays, as a value, so
            // the record still says what it was blocked on.
            legalDocumentId: null,
            // There is nobody left to write to, and no reason to keep holding a
            // routable address for somebody who asked to be forgotten.
            subjectEmail: tombstoneEmail(request.userId ?? request.id),
          },
        });

        if (request.legalDocumentId) {
          // The one place a fiscal document may be deleted, and the flag says
          // so by name. `SET LOCAL` scopes it to THIS transaction: it cannot
          // leak to another session and cannot outlive the statements below.
          await tx.$executeRawUnsafe(`SET LOCAL app.erasure_discharge = 'on'`);
          await tx.legalDocumentLine.deleteMany({
            where: { documentId: request.legalDocumentId },
          });
          await tx.legalDocument.delete({ where: { id: request.legalDocumentId } });
        }
      });
      documentNumbers.push(request.documentNumber);
      discharged += 1;
    } catch (error) {
      // One request failing must not strand the others. It stays pending and
      // the next run tries again — which is the right behaviour for an
      // obligation: it does not expire because a run failed.
      logger.error(
        {
          pendingErasureId: request.id,
          documentNumber: request.documentNumber,
          error: error instanceof Error ? error.message : String(error),
        },
        "deferred erasure could not be discharged; it stays pending",
      );
    }
  }

  return { due: due.length - waiting, discharged, documentNumbers };
}
