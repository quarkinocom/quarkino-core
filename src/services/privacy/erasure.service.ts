import type { Prisma } from "../../generated/prisma/client.js";
import { personalData, type HoldsPersonalData, type PersonLink } from "./personal-data.js";
import { getLegalDocumentRetentionYears } from "../settings/legal-settings.js";
import { accountErasureSteps, type ErasureSettle } from "./erasure-steps.js";

/**
 * Erasing a person, from the map rather than from memory (#548, T547.1b).
 *
 * The erasure this replaces was a hand-written list inside a transaction: nine
 * models handled, a fixed set of columns scrubbed, and twenty-eight models plus
 * five columns that appeared beside it afterwards and fell silently outside.
 * Nothing was wrong with the code — the problem was that it could only be right
 * on the day it was written.
 *
 * So the list is gone. `personal-data.ts` says what every model holds and what
 * happens to it, and this walks that map. A model added to the schema and not
 * to the map fails a test; a model in the map and not wired here fails the test
 * that iterates the map against the database. Neither can be forgotten because
 * neither is remembered.
 *
 * ## Order comes from the map, not from the author
 *
 * A child row has to go before its parent, or a foreign key refuses. That order
 * is already written down — a `parent` link IS the edge — so it is derived
 * rather than hand-maintained. `Reservation` is the case that proves it matters:
 * its link to `Cart` is `SetNull`, so deleting the cart first would leave the
 * reservation behind with nothing pointing at it.
 *
 * ## Not null is the awkward case, and it is handled rather than avoided
 *
 * A NOT NULL column holding personal data cannot be nulled. Pretending
 * otherwise is how a column gets quietly dropped from the list to stop an
 * erasure throwing: the constraint refuses, somebody removes the column, and
 * the data stays forever. The map says what such a column becomes instead.
 */

/** The Prisma client (or transaction) surface this needs. */
type Client = Prisma.TransactionClient;

/** `CaseDownloadToken` → `caseDownloadToken`, the delegate name on the client. */
export function delegateName(model: string): string {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

export interface ErasureSubject {
  id: string;
  /**
   * Null for an account that never had one (M80 T80.16). Where a deferred
   * erasure is reported; never what a row is matched by (`verifiedEmail` is).
   */
  email: string | null;
  /**
   * The account's address when it is verified, else null: what a link's
   * address column is matched against, as the data copy matches (F-089). An
   * address nobody proved reaches no guest's row: matching by it would erase
   * another person's records with this account.
   */
  verifiedEmail: string | null;
  /** Only read to keep an address the deferred erasure can still be reported to. */
  phone?: string | null;
  /**
   * The account's phone when it is verified, else null: what a link's
   * `verifiedPhone` column is matched against. Never an unverified phone.
   */
  verifiedPhone?: string | null;
}

/**
 * A row is found by an address only where the subject HAS one. `{ email: null }`
 * is not "no rows": it is every row whose address is empty, which for an
 * account without an email would be everybody else's.
 */
function addressClause(column: string, subject: ErasureSubject): Prisma.InputJsonObject[] {
  return subject.verifiedEmail === null ? [] : [{ [column]: subject.verifiedEmail }];
}

/** A `where` that matches nothing, on a column the model certainly has. */
function noRows(column: string): Prisma.InputJsonObject {
  return { [column]: { in: [] } };
}

/** The non-routable address a scrubbed row keeps, so uniqueness still holds. */
export function tombstoneEmail(subjectId: string): string {
  return `deleted+${subjectId}@deleted.invalid`;
}

/**
 * The `where` that finds this model's rows for one person.
 *
 * Three shapes, one per link kind, and the parent kind recurses — a download
 * token is reached through its document, which is reached through its case,
 * which names the account. Prisma expresses exactly that as a nested relation
 * filter, so the recursion is the query.
 */
export function whereForSubject(model: string, subject: ErasureSubject): Prisma.InputJsonObject {
  const entry = personalData()[model];
  if (!entry || entry.holds !== "personal") {
    throw new Error(`${model} is not classified as holding personal data`);
  }
  return buildWhere(model, entry.link, subject);
}

function buildWhere(
  model: string,
  link: PersonLink,
  subject: ErasureSubject,
): Prisma.InputJsonObject {
  switch (link.by) {
    case "column": {
      const clauses: Prisma.InputJsonObject[] = [{ [link.via]: subject.id }];
      // A second column that also names a person — an invitation has both a
      // recipient and an acceptor, an order has an account and a guest address.
      if (link.and) {
        if (/email/i.test(link.and)) clauses.push(...addressClause(link.and, subject));
        else clauses.push({ [link.and]: subject.id });
      }
      // A guest's row that gave only a phone, found through the account's
      // verified phone; with no verified phone there is no clause at all.
      if (link.verifiedPhone && subject.verifiedPhone) {
        clauses.push({ [link.verifiedPhone]: subject.verifiedPhone });
      }
      return clauses.length === 1 ? clauses[0]! : { OR: clauses };
    }
    case "email": {
      const clauses: Prisma.InputJsonObject[] = addressClause(link.via, subject);
      if (link.and) clauses.push({ [link.and]: subject.id });
      if (clauses.length === 0) return noRows(link.via);
      return clauses.length === 1 ? clauses[0]! : { OR: clauses };
    }
    case "parent": {
      const parent = personalData()[link.via];
      if (!parent || parent.holds !== "personal" || !link.through) {
        throw new Error(`${model} has a parent link that leads nowhere`);
      }
      return { [link.through]: buildWhere(link.via, parent.link, subject) };
    }
  }
}

/**
 * Delete children before parents, derived from the `parent` links.
 *
 * A depth-first walk with a visited set: a model's parent is emitted after it,
 * so the deepest child is first. Cycles cannot occur — the map's own test
 * forbids them — but the visited set makes the walk terminate regardless of
 * what somebody writes next.
 */
export function deletionOrder(models: readonly string[]): string[] {
  const depth = (model: string, seen: Set<string>): number => {
    const entry = personalData()[model];
    if (!entry || entry.holds !== "personal" || entry.link.by !== "parent") return 0;
    if (seen.has(model)) return 0;
    seen.add(model);
    return 1 + depth(entry.link.via, seen);
  };
  // Deepest first. A stable sort keeps the map's own order within a depth, so
  // the sequence is readable in a log rather than arbitrary.
  return [...models].sort((a, b) => depth(b, new Set()) - depth(a, new Set()));
}

/** What a `scrub`/`detach` writes: the nulls, the replacements, and the link. */
export function erasureDataFor(
  entry: HoldsPersonalData,
  subject: Pick<ErasureSubject, "id">,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const column of entry.columns ?? []) data[column] = null;
  for (const [column, value] of Object.entries(entry.replace ?? {})) {
    data[column] =
      value === "@tombstone" ? tombstoneEmail(subject.id) : value === "@empty-json" ? {} : value;
  }
  // A detach also drops the link itself — that is what makes it a detach.
  //
  // ONLY when the link IS a column, and that is a deliberate limit rather than
  // completeness. `link.via` names a column for `by: "column"`; for
  // `by: "parent"` it names a MODEL and for `by: "email"` it names the column
  // holding an address, and nulling either would be wrong.
  //
  // So a detach whose link is not a column must name its own columns
  // explicitly, or it replaces some fields and leaves the row still pointing at
  // the person — a detach that detaches nothing, reporting success.
  // `NotificationDelivery` (M41) is the first `by: "email"` + `detach` pair in
  // the map and it had exactly that bug; `personal-data.test.ts` now asserts
  // the rule over the whole map so the next one cannot.
  //
  // A `by: "parent"` detach needs no columns of its own: detaching the PARENT
  // is what breaks the link, which is what the `deletionOrder` pass makes
  // reliable.
  if (entry.erase === "detach" && entry.link.by === "column") data[entry.link.via] = null;
  return data;
}

/** One record a legal obligation is keeping, and when that obligation expires. */
export interface DeferredErasure {
  readonly model: string;
  readonly documentNumber: string;
  readonly executableAt: Date;
}

export interface ErasureReport {
  /** model → rows affected, for the audit trail and for the tests. */
  readonly touched: Record<string, number>;
  /**
   * What was NOT erased because a legal obligation still requires it, and the
   * date each obligation expires (GDPR Art. 12/17).
   *
   * The caller tells the subject. A silent partial erasure is the failure mode
   * here: the person believes they are gone, and they are not.
   */
  readonly deferred: DeferredErasure[];
  /**
   * What the units' erasure steps left for after the commit (#182 C12): a
   * stored file, a realtime event. The caller runs them once its transaction
   * has committed, and only then.
   */
  readonly settle: ErasureSettle[];
}

/**
 * Apply the map to one person, inside the caller's transaction.
 *
 * The caller owns the transaction because it also owns the guards — the last
 * active admin, the last holder of the instance floor — and those must be
 * decided in the same transaction that does this. Splitting them would let an
 * account pass the guard and be erased after another one had already gone.
 */
export async function eraseUserData(tx: Client, subject: ErasureSubject): Promise<ErasureReport> {
  const touched: Record<string, number> = {};

  // 0. The units' own steps (#182 C12), BEFORE the map: the map is about to
  //    null the columns a step finds the person's rows by and tombstone the
  //    address it may match them on. A step writes through `tx`; what cannot
  //    be rolled back it hands back, to be settled after the commit.
  const settle: ErasureSettle[] = [];
  for (const step of accountErasureSteps()) {
    const after = await step.run(tx, {
      id: subject.id,
      email: subject.email,
      verifiedEmail: subject.verifiedEmail,
    });
    if (after) settle.push(after);
  }

  const personal = Object.entries(personalData()).filter(
    (pair): pair is [string, HoldsPersonalData] => pair[1].holds === "personal",
  );

  // 1. Delete, children first.
  const toDelete = personal.filter(([, e]) => e.erase === "delete").map(([model]) => model);
  for (const model of deletionOrder(toDelete)) {
    // `eraseOnly` narrows the delete to the rows that are really this person's
    // (#689). ANDed with the subject predicate rather than replacing it, so it
    // can only spare rows and can never widen the erasure onto somebody else's.
    const narrowing = personalData()[model];
    const only =
      narrowing && narrowing.holds === "personal" ? narrowing.eraseOnly?.where : undefined;
    const where = whereForSubject(model, subject);
    const result = await delegate(tx, model).deleteMany({
      where: only ? { AND: [where, only] } : where,
    });
    touched[model] = result.count;

    // What the narrowing spared is DETACHED, not left behind. A row the
    // erasure declined to delete must still stop naming the person — and for
    // `SavedView` it is also what keeps the row usable, because a ROLE view is
    // reached through its owner's role assignments and those are deleted by
    // this same run (#689).
    if (only && narrowing?.holds === "personal" && narrowing.link.by === "column") {
      const detached = await delegate(tx, model).updateMany({
        where,
        data: { [narrowing.link.via]: null },
      });
      touched[model] = (touched[model] ?? 0) + detached.count;
    }
  }

  // 2. Detach: the row survives as a business record, the person does not.
  //
  // CHILDREN FIRST, the same way the deletes above go — and for a reason that
  // only appears once a detached model has a detached child. A parent's detach
  // nulls the very column its children are reached THROUGH, so detaching the
  // parent first leaves every child untouched while the run reports success.
  // M40's `Claim`/`ClaimItem` pair is the first to have that shape; the order
  // is derived rather than relied on from the map's own layout.
  const toDetach = new Map(personal.filter(([, e]) => e.erase === "detach"));
  for (const model of deletionOrder([...toDetach.keys()])) {
    const entry = toDetach.get(model)!;
    const where = whereForSubject(model, subject);
    // `eraseOnly` narrows a detach as it narrows a delete (#182): the rows it
    // names lose their columns, and the rest lose only the link. A helpdesk
    // message the person wrote as the requester goes blank; a reply they wrote
    // as an agent is the organisation's answer, and keeps its words.
    const only = entry.eraseOnly?.where;
    const result = await delegate(tx, model).updateMany({
      where: only ? { AND: [where, only] } : where,
      data: erasureDataFor(entry, subject),
    });
    touched[model] = result.count;
    if (only && entry.link.by === "column") {
      const detached = await delegate(tx, model).updateMany({
        where,
        data: { [entry.link.via]: null },
      });
      touched[model] = (touched[model] ?? 0) + detached.count;
    }
  }

  // 3. Scrub the account row itself, last — every `where` above reads its id
  //    and its address, and one of them is about to become a tombstone.
  for (const [model, entry] of personal.filter(([, e]) => e.erase === "scrub")) {
    const result = await delegate(tx, model).updateMany({
      where: { id: subject.id },
      data: erasureDataFor(entry, subject),
    });
    touched[model] = result.count;
  }

  // 4. `retain` usually does nothing, deliberately and with the reason on the
  //    record. The exception is a retention that POSTPONES the request rather
  //    than cancelling it: those record what they are blocked on, so the
  //    request outlives this run and is carried out when the obligation expires.
  const deferred: DeferredErasure[] = [];
  for (const [model, entry] of personal.filter(
    ([, e]) => e.erase === "retain" && e.deferUntilRetentionLapses,
  )) {
    deferred.push(...(await recordDeferredErasure(tx, model, entry, subject)));
  }

  // 5. The accounts that were absorbed into this one (M81 T81.12). A merge
  //    leaves some rows with the absorbed account on purpose (a clashing
  //    reaction, a delivery record), and those are this person's data too: an
  //    erasure that stopped at the survivor would leave them for ever under a
  //    tombstone nobody can ask about. One level is all there is: an account
  //    absorbed into an absorbed account is re-pointed at the survivor.
  const absorbed = await tx.user.findMany({
    where: { mergedIntoId: subject.id },
    select: { id: true },
  });
  for (const account of absorbed) {
    const theirs = await eraseUserData(tx, { id: account.id, email: null, verifiedEmail: null });
    for (const [model, count] of Object.entries(theirs.touched)) {
      touched[model] = (touched[model] ?? 0) + count;
    }
    deferred.push(...theirs.deferred);
    settle.push(...theirs.settle);
  }

  return { touched, deferred, settle };
}

/**
 * Records an erasure request against each row a retention obligation is keeping.
 *
 * `LegalDocument` is the only model with this shape today, and the code is
 * written to the DECLARATION rather than to that fact: a second one is an entry
 * in the map, not a branch here.
 */
async function recordDeferredErasure(
  tx: Client,
  model: string,
  entry: HoldsPersonalData,
  subject: ErasureSubject,
): Promise<DeferredErasure[]> {
  const defer = entry.deferUntilRetentionLapses;
  if (!defer) return [];

  const rows = (await (
    tx as unknown as Record<string, { findMany(args: unknown): Promise<Record<string, unknown>[]> }>
  )[delegateName(model)]!.findMany({
    where: whereForSubject(model, subject),
    select: { id: true, documentNumber: true, [defer.from]: true },
  })) as { id: string; documentNumber: string; [key: string]: unknown }[];
  if (rows.length === 0) return [];

  // Read ONCE, here, and then frozen onto every row. An operator who shortens
  // the setting afterwards must not be able to bring somebody's document
  // forward, and one who lengthens it must not be able to push an accepted
  // request away — the date the subject was told is the date that governs.
  const years = await getLegalDocumentRetentionYears();

  const recorded: DeferredErasure[] = [];
  for (const row of rows) {
    const from = row[defer.from];
    if (!(from instanceof Date)) continue;
    // Retention runs to the END of the year of issue plus the period, which is
    // how every jurisdiction in the review states it — so the executable date
    // is the first instant after that.
    const executableAt = new Date(Date.UTC(from.getUTCFullYear() + years + 1, 0, 1));

    await tx.pendingErasure.upsert({
      // Asking twice is the same request, not a second one.
      where: { userId_legalDocumentId: { userId: subject.id, legalDocumentId: row.id } },
      update: {},
      create: {
        userId: subject.id,
        // Where the discharge is reported. An account with no email is told on
        // its phone; one with neither is told nowhere, and the column still
        // has to hold something that routes to nobody.
        subjectEmail: subject.email ?? subject.phone ?? tombstoneEmail(subject.id),
        legalDocumentId: row.id,
        documentNumber: row.documentNumber,
        executableAt,
      },
    });
    recorded.push({ model, documentNumber: row.documentNumber, executableAt });
  }
  return recorded;
}

interface WriteDelegate {
  deleteMany(args: { where: unknown }): Promise<{ count: number }>;
  updateMany(args: { where: unknown; data: unknown }): Promise<{ count: number }>;
}

function delegate(tx: Client, model: string): WriteDelegate {
  const name = delegateName(model);
  const found = (tx as unknown as Record<string, WriteDelegate | undefined>)[name];
  if (!found?.deleteMany) {
    // Only reachable if the map names a model the client does not have, which
    // its own test already refuses — so this is the belt to that braces.
    throw new Error(`No Prisma delegate for "${model}" (looked for "${name}")`);
  }
  return found;
}
