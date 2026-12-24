import { firstNameOf } from "../../user/addressee.js";
import type { FastifyBaseLogger } from "fastify";
import { prisma } from "../../../database/prisma.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { USER_ABSORBED } from "../../../modules/kernel/public/events.js";
import { BadRequestError, NotFoundError } from "../../../utils/app-error.js";
import { AuditAction, AuditTargetType } from "../../audit/audit.service.js";
import { holdsARole } from "../../authz/role-holder.js";
import { emit } from "../../events/emit.js";
import { notify } from "../../notifications/notify.js";
import { captureChange } from "../../history/capture.js";
import { ROOT_ORGANIZATION_ID } from "../../organization/constants.js";
import { erasureDataFor } from "../../privacy/erasure.service.js";
import { personalData, type HoldsPersonalData } from "../../privacy/personal-data.js";
import {
  mergeRefused,
  type AccountMergeStep,
  type MergeContext,
  type MergeStepNote,
} from "./define.js";
import { moveRows } from "./move.js";
import { mergePlan, type MergePlan } from "./plan.js";
import { knownMergeSteps } from "./registry.js";

/**
 * One account from two (M81 T81.12, D81.10).
 *
 * `from` is absorbed into `into`: in one transaction, under a lock on both
 * accounts, every merge step runs in order, every model that `moves` is
 * re-pointed, and `from` is left a tombstone that names its survivor. It is
 * audited, and it is not undone: there is no un-merge, because the two
 * accounts' rows cannot be told apart afterwards and one of them had its
 * credentials destroyed.
 *
 * ## 🔒 What this trusts
 *
 * The caller's word that both accounts are one person's. Nothing here can
 * check it. So it is reachable two ways and no third: an operator holding
 * `users:merge` behind a fresh step-up, and `identityApi.attachVerifiedPhone`
 * with `absorb`, where a provider vouched for a number another account
 * signs in with and an operator switched that on. A merge on a claim nobody
 * proved hands one person another's orders and balance.
 *
 * ## What is refused, and what is merely blocked
 *
 * `account.merge_refused` (403): these two are never merged. The same
 * account; one that is closed, deactivated or already absorbed elsewhere; an
 * administrator on either side (a merge must not be a way to a role, nor a
 * way to end one); accounts that belong to different organisations.
 *
 * `account.merge_blocked` (409), thrown by a step: something stands in the way
 * that somebody can clear (a hold on a balance). Nothing was changed, and the
 * same merge may be asked again.
 *
 * ## Asked twice
 *
 * A second call for the same pair finds `from` already absorbed into `into`
 * and answers `absorbed: false` having written nothing. Two calls at once are
 * serialised by the row locks, taken lower id first so that the merge of A
 * into B and of B into A cannot wait on each other; the second then finds the
 * first's work.
 *
 * ## The survivor is told
 *
 * A merge adds ways of signing in to the surviving account, and until the M81
 * review (A3) it did so in silence: the account's holder could find a
 * messenger identity on their account that they had never linked, and nothing
 * had said so. Once the merge has committed, `account.absorbed_another` goes
 * to the SURVIVING account, by whichever of its addresses a channel reaches,
 * for both doors: the provider's word and the operator's desk. It is a
 * security notice (`account_security`), so its holder cannot switch it off.
 * It is sent after the commit and outside it: a notice of a merge that rolled
 * back would be a lie, and a failed send must not undo a merge.
 *
 * ## A dry run is the merge, rolled back
 *
 * `dryRun` runs everything above, refusals included, and then lets the
 * transaction roll back, as the import preview does. So it cannot say anything
 * the merge would not do, and it writes nothing whatever a step does. Nobody is
 * told. It holds the two accounts' locks while it counts, as the merge would.
 */

export interface MergeActor {
  /** Who decided: an administrator at the desk, or a module that verified the person. */
  readonly kind: "admin" | "module";
  /** The operator's account, or the account that proved itself to the module. */
  readonly userId: string;
  /** For a module: what vouched, as `identity:telegram`. */
  readonly via?: string;
}

export interface AbsorbInput {
  readonly fromUserId: string;
  readonly intoUserId: string;
  readonly actor: MergeActor;
  /** Why, in the words of whoever decided. Kept on the audit entry. */
  readonly reason: string;
  readonly logger?: FastifyBaseLogger;
  /** Answer what the merge would do, and do none of it. */
  readonly dryRun?: boolean;
}

export interface AbsorbResult {
  readonly fromUserId: string;
  /** The surviving account. */
  readonly intoUserId: string;
  /** False where `from` had already been absorbed into `into`: nothing was written. */
  readonly absorbed: boolean;
  /** How many rows of each model changed owner: what a dry run would move. */
  readonly moved: Readonly<Record<string, number>>;
  /** What each step counted of the models it moves itself: `kernel.contact_details` its addresses. */
  readonly steps: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** The counts of the steps' notes. A note also names providers and amounts, which are the audit entry's. */
function countsOf(notes: Readonly<Record<string, object>>): AbsorbResult["steps"] {
  const out: Record<string, Record<string, number>> = {};
  for (const [step, note] of Object.entries(notes)) {
    const counts = Object.entries(note).filter(
      (entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0,
    );
    if (counts.length > 0) out[step] = Object.fromEntries(counts);
  }
  return out;
}

/** Ends a dry run: thrown inside the transaction, so that nothing in it stands. */
class DryRunDone extends Error {
  constructor(readonly result: AbsorbResult) {
    super("dry run");
  }
}

/** What a test substitutes: a plan and steps that know a fixture's table. */
export interface AbsorbParts {
  readonly plan?: MergePlan;
  readonly steps?: readonly AccountMergeStep[];
  /** Re-points one column of one model. The kernel's goes through the client's delegates. */
  readonly move?: (
    tx: Prisma.TransactionClient,
    model: string,
    column: string,
    context: MergeContext,
  ) => Promise<number>;
}

const REASON_MAX = 500;
/** A merge is a few dozen statements; the client's five seconds is for one. */
const TRANSACTION = { maxWait: 10_000, timeout: 60_000 } as const;

const PARTY = {
  id: true,
  email: true,
  status: true,
  role: true,
  deletedAt: true,
  mergedIntoId: true,
} as const;

export async function absorbAccounts(
  input: AbsorbInput,
  parts: AbsorbParts = {},
): Promise<AbsorbResult> {
  const { fromUserId, intoUserId, actor } = input;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (reason === "" || reason.length > REASON_MAX) {
    throw new BadRequestError({ messageKey: "account.merge_reason_required" });
  }
  if (fromUserId === intoUserId) throw mergeRefused("same_account");

  const plan = parts.plan ?? mergePlan();
  const steps = parts.steps ?? knownMergeSteps();
  const move = parts.move ?? moveRows;
  // A decision that names a step nobody runs would leave its rows behind in
  // silence. Found here, before anything is locked, and at composition.
  const known = new Set(steps.map((step) => step.key));
  const missing = [...plan.stepKeys.keys()].filter((key) => !known.has(key)).sort();
  if (missing.length > 0) {
    throw new Error(
      `A merge cannot run: no unit this process knows contributes the merge step(s) ` +
        `${missing.map((key) => `"${key}"`).join(", ")}, which ` +
        `${missing.flatMap((key) => plan.stepKeys.get(key) ?? []).join(", ")} name.`,
    );
  }

  const context: MergeContext = Object.freeze({ fromUserId, intoUserId });
  // What the kernel's own step reports it moved, for the notice below.
  let identitiesMoved: readonly string[] = [];
  const merge = prisma.$transaction(async (tx): Promise<AbsorbResult> => {
    // Lower id first, whichever is absorbed.
    for (const id of [fromUserId, intoUserId].sort()) {
      await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${id} FOR UPDATE`;
    }
    const from = await tx.user.findUnique({ where: { id: fromUserId }, select: PARTY });
    const into = await tx.user.findUnique({ where: { id: intoUserId }, select: PARTY });
    if (!from || !into) throw new NotFoundError({ messageKey: "user.not_found" });

    // Asked again: the first call's work stands and nothing is written.
    if (from.mergedIntoId === into.id)
      return { fromUserId, intoUserId, absorbed: false, moved: {}, steps: {} };
    for (const party of [from, into]) {
      if (party.deletedAt !== null || party.status !== "ACTIVE" || party.mergedIntoId !== null) {
        throw mergeRefused("account_closed");
      }
    }
    await refuseAdministrators(tx, [from, into]);
    await refuseAcrossOrganizations(tx, from.id, into.id);

    const notes: Record<string, MergeStepNote> = {};
    for (const step of steps) {
      const note = await step.run(tx, context);
      if (note && Object.keys(note).length > 0) notes[step.key] = note;
    }
    const moved: Record<string, number> = {};
    for (const planned of plan.moves) {
      let count = 0;
      for (const column of planned.columns) count += await move(tx, planned.model, column, context);
      if (count > 0) moved[planned.model] = count;
    }

    // The tombstone: scrubbed exactly as an erased account's row is, from the
    // same map, so it reaches and identifies nobody; then marked absorbed.
    // What was the person's is on the survivor by now.
    const before = await tx.user.findUniqueOrThrow({ where: { id: fromUserId } });
    const after = await tx.user.update({
      where: { id: fromUserId },
      data: {
        ...erasureDataFor(personalData().User as HoldsPersonalData, {
          id: fromUserId,
          email: from.email,
        }),
        deletedAt: new Date(),
        status: "DISABLED",
        mergedIntoId: intoUserId,
      },
    });
    // The account's own history says it was closed, as an erasure's does:
    // which columns changed, and the values only of those that identify nobody.
    await captureChange(tx, "user", { before, after });
    // An account absorbed into `from` earlier follows it, so the column always
    // names the account the person is found under.
    await tx.user.updateMany({
      where: { mergedIntoId: fromUserId },
      data: { mergedIntoId: intoUserId },
    });

    // In the transaction and not through `recordAudit`, which never fails its
    // caller: a merge with no record of who decided it must not commit.
    await tx.auditLog.create({
      data: {
        organizationId: ROOT_ORGANIZATION_ID,
        actorId: actor.userId,
        action: AuditAction.UserAbsorbed,
        targetType: AuditTargetType.User,
        targetId: intoUserId,
        metadata: {
          fromUserId,
          intoUserId,
          actorKind: actor.kind,
          ...(actor.via !== undefined ? { via: actor.via } : {}),
          reason,
          moved,
          steps: notes,
        },
      },
    });
    await emit(tx, USER_ABSORBED, { fromUserId, intoUserId });
    const gained = notes[IDENTITIES_STEP]?.identitiesMoved;
    identitiesMoved = Array.isArray(gained) ? gained.map(String) : [];
    const done = { fromUserId, intoUserId, absorbed: true, moved, steps: countsOf(notes) };
    if (input.dryRun) throw new DryRunDone(done);
    return done;
  }, TRANSACTION);
  let result: AbsorbResult;
  try {
    result = await merge;
  } catch (error) {
    if (error instanceof DryRunDone) return error.result;
    throw error;
  }
  if (result.absorbed) await tellTheSurvivor(intoUserId, fromUserId, identitiesMoved);
  return result;
}

/** The kernel step whose note names the identities that moved (`kernel-steps.ts`). */
const IDENTITIES_STEP = "kernel.identities";

/**
 * The notice to the surviving account (M81 review A3). By account and not by
 * address: an account that signs in with a phone alone has no email to write
 * to, and each kind finds what it can reach. A provider's KEY is named, never
 * a subject: the key says which messenger, the subject says who.
 */
async function tellTheSurvivor(
  intoUserId: string,
  fromUserId: string,
  identitiesMoved: readonly string[],
): Promise<void> {
  const survivor = await prisma.user.findUnique({
    where: { id: intoUserId },
    select: { firstName: true, lastName: true },
  });
  await notify(
    "account.absorbed_another",
    {
      firstName: survivor ? firstNameOf(survivor) : "",
      at: new Date().toISOString(),
      identities: identitiesMoved.length > 0 ? identitiesMoved.join(", ") : "—",
    },
    // An account is absorbed once, so the absorbed id is the whole key.
    { accounts: intoUserId, dedupeKey: `account-absorbed-${fromUserId}` },
  );
}

/**
 * 🔒 An administrator is on neither side. Absorbing one would end an
 * operator's account by a path that asks none of what deactivating one asks;
 * absorbing INTO one would hand its holder's session a second person's data.
 * An account with a role assignment and the customer role is treated as one:
 * `holdsARole` decides, and the session hand-off asks it the same question.
 */
async function refuseAdministrators(
  tx: Prisma.TransactionClient,
  parties: ReadonlyArray<{ id: string; role: string }>,
): Promise<void> {
  if (await holdsARole(tx, parties)) throw mergeRefused("administrator");
}

/**
 * Two accounts that belong to different organisations are not one person's
 * account in two places: each organisation gave its own membership, and
 * neither agreed to the other's.
 */
async function refuseAcrossOrganizations(
  tx: Prisma.TransactionClient,
  fromUserId: string,
  intoUserId: string,
): Promise<void> {
  const rows = await tx.membership.findMany({
    where: { userId: { in: [fromUserId, intoUserId] } },
    select: { userId: true, organizationId: true },
  });
  const of = (userId: string) =>
    rows
      .filter((row) => row.userId === userId)
      .map((row) => row.organizationId)
      .sort()
      .join(",");
  if (of(fromUserId) !== of(intoUserId)) throw mergeRefused("organizations_differ");
}
