import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { isPersonOf } from "../user/person-reach.js";
import { prisma } from "../../database/prisma.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { hasCapability, type Capability, type CapabilitySet } from "../authz/capabilities.js";
import { whereForOrg } from "../authz/scope.js";
import { resolveAdminActors, staffOf, type ActorRef } from "../actor/actor.js";
import { pageMeta, resolvePage } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { remarkListContract } from "../../models/remarks/remark.schemas.js";
import { notify } from "../notifications/notify.js";
import { mentionExcerpt, parseMentions, resolveMentions } from "./mentions.js";
import { listDateContext } from "../settings/report-settings.js";

/**
 * Internal remarks (M37 T37.3a).
 *
 * The back office's working memory: a note against a record, attributed, and
 * never visible to a customer. The "never visible" half is not enforced by
 * careful mappers — it is enforced structurally by T37.3b's scan over the
 * customer-facing surface, because a mapper is only as good as the last person
 * who edited it.
 */

/** Which records may carry remarks, and what it takes to read them. */
export const REMARKABLE = {
  order: "orders:manage",
  entry: "content:manage",
  user: "users:manage",
  case: "cases:manage",
} as const satisfies Record<string, Capability>;

export type RemarkTarget = keyof typeof REMARKABLE;

export function isRemarkTarget(value: string): value is RemarkTarget {
  return Object.prototype.hasOwnProperty.call(REMARKABLE, value);
}

export interface RemarkActor {
  id: string;
  capabilities: CapabilitySet;
  organizationId: string;
  /** Whether they speak for the instance over accounts; by default, acting in its own organisation. */
  opensAccounts?: boolean;
}

const forInstance = (actor: RemarkActor) =>
  actor.opensAccounts ?? actor.organizationId === ROOT_ORGANIZATION_ID;

/**
 * Which notes on a record this caller reads (#222). Every other record belongs to one
 * organisation, and so do its notes. An account does not: a note on one records
 * where it was written, an organisation reads its own, and the instance all.
 */
function ownNotes(targetType: string, actor: RemarkActor): Prisma.RemarkWhereInput {
  if (targetType !== "user" || forInstance(actor)) return {};
  return { organizationId: actor.organizationId };
}

export interface RemarkDTO {
  id: string;
  targetType: string;
  targetId: string;
  authorId: string;
  author: ActorRef | null;
  body: string;
  isPinned: boolean;
  threadRootId: string | null;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Which mentions in THIS write did not reach anybody (M51 T51.7a, #228 AC2).
   *
   * Present on a create or an update and absent on a read, because it is the
   * outcome of an action rather than a property of the row. Handles only: an
   * author learning that a colleague lacks `orders:manage` is a smaller
   * disclosure than the record, but it is still one (#228 AC3).
   */
  mentionsNotDelivered?: string[];
}

/**
 * The target must exist AND be one this caller may read.
 *
 * 404 rather than 403 when it is not (AC4). A 403 would confirm the record
 * exists, which is a disclosure the remark surface has no business making —
 * and remarks are unreachable through a target you cannot reach, by
 * construction rather than by a second check.
 */
export async function assertTargetReadable(
  targetType: string,
  targetId: string,
  actor: RemarkActor,
): Promise<void> {
  // Not an assertion signature: TypeScript does not allow one on an async
  // function, so the narrowing is done with a local instead.
  if (!isRemarkTarget(targetType)) {
    throw new NotFoundError({ messageKey: "remark.target_not_supported", params: { targetType } });
  }
  if (!hasCapability(actor.capabilities, REMARKABLE[targetType])) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  const kind: RemarkTarget = targetType;
  const org = whereForOrg("own_org", actor.organizationId);
  const found =
    kind === "order"
      ? await prisma.order.findFirst({ where: { id: targetId, ...org }, select: { id: true } })
      : kind === "entry"
        ? await prisma.entry.findFirst({ where: { id: targetId, ...org }, select: { id: true } })
        : kind === "case"
          ? await prisma.case.findFirst({ where: { id: targetId, ...org }, select: { id: true } })
          : forInstance(actor)
            ? await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } })
            : await isPersonOf(targetId, actor.organizationId);
  if (!found) throw new NotFoundError({ messageKey: "remark.target_not_found" });
}

/** A note another organisation wrote is one that does not exist. */
export function assertOwnNote(
  row: { targetType: string; organizationId: string | null },
  actor: RemarkActor,
): void {
  if (row.targetType !== "user" || forInstance(actor)) return;
  if (row.organizationId !== actor.organizationId) {
    throw new NotFoundError({ messageKey: "remark.not_found" });
  }
}

/** The organisation a remarkable record belongs to, or null for an instance-wide one (an account). */
export async function organizationOfTarget(target: {
  targetType: string;
  targetId: string;
}): Promise<string | null> {
  const where = { where: { id: target.targetId }, select: { organizationId: true } } as const;
  const row =
    target.targetType === "order"
      ? await prisma.order.findUnique(where)
      : target.targetType === "entry"
        ? await prisma.entry.findUnique(where)
        : target.targetType === "case"
          ? await prisma.case.findUnique(where)
          : null;
  return row?.organizationId ?? null;
}

function toDTO(
  row: {
    id: string;
    targetType: string;
    targetId: string;
    authorId: string;
    body: string;
    isPinned: boolean;
    threadRootId: string | null;
    parentId: string | null;
    createdAt: Date;
    updatedAt: Date;
  },
  actors: ReadonlyMap<string, ActorRef>,
): RemarkDTO {
  return {
    id: row.id,
    targetType: row.targetType,
    targetId: row.targetId,
    authorId: row.authorId,
    author: actors.get(row.authorId) ?? null,
    body: row.body,
    isPinned: row.isPinned,
    threadRootId: row.threadRootId,
    parentId: row.parentId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listRemarks(
  targetType: string,
  targetId: string,
  actor: RemarkActor,
  query: ListQueryInput = {},
) {
  await assertTargetReadable(targetType, targetId, actor);
  // The querystring declares this contract's `sort`, date bounds and id set,
  // so they are resolved here rather than accepted and dropped (#1127).
  const dateContext = query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where: listed, orderBy } = remarkListContract.resolve(query, dateContext);
  const page = resolvePage(query);
  // The caller's filters sit beside the record under `AND`: they narrow one
  // record's notes and can never reach another record's.
  const where: Prisma.RemarkWhereInput = {
    AND: [listed, { targetType, targetId }, ownNotes(targetType, actor)],
  };
  const [rows, total] = await prisma.$transaction([
    prisma.remark.findMany({
      where,
      // Pinned first regardless of age (AC3), then the caller's order — newest
      // first unless they asked otherwise. The pin is not a sort key a caller
      // replaces: it is the note the team agreed everybody reads first, so a
      // sort orders the notes within it, never across it.
      orderBy: [{ isPinned: "desc" }, ...(orderBy as Prisma.RemarkOrderByWithRelationInput[])],
      skip: page.skip,
      take: page.take,
    }),
    prisma.remark.count({ where }),
  ]);
  const actors = await resolveAdminActors(rows.map((row) => row.authorId));
  return { remarks: rows.map((row) => toDTO(row, actors)), ...pageMeta(total, page) };
}

export async function createRemark(
  targetType: string,
  targetId: string,
  actor: RemarkActor,
  input: { body: string; parentId?: string; isPinned?: boolean },
): Promise<RemarkDTO> {
  await assertTargetReadable(targetType, targetId, actor);

  // The thread root, denormalised onto the new row. A reply to a reply still
  // carries the FIRST remark's id, which is what makes a thread one query.
  let threadRootId: string | null = null;
  if (input.parentId) {
    const parent = await prisma.remark.findFirst({
      where: { AND: [{ id: input.parentId, targetType, targetId }, ownNotes(targetType, actor)] },
      select: { id: true, threadRootId: true },
    });
    if (!parent) throw new NotFoundError({ messageKey: "remark.parent_not_found" });
    threadRootId = parent.threadRootId ?? parent.id;
  }

  const row = await prisma.remark.create({
    data: {
      targetType,
      targetId,
      authorId: actor.id,
      body: input.body,
      isPinned: input.isPinned ?? false,
      parentId: input.parentId ?? null,
      threadRootId,
      // Null is the instance's own, as every note was before (#222).
      organizationId: targetType === "user" && !forInstance(actor) ? actor.organizationId : null,
    },
  });
  const mentions = await notifyMentions(row, actor, parseMentions(input.body));
  const actors = await resolveAdminActors([row.authorId]);
  return { ...toDTO(row, actors), mentionsNotDelivered: mentions };
}

/**
 * Tell the people a remark names, and hand back the ones it could not.
 *
 * 🔒 The recipients come from `mentions.ts`, which has already asked whether
 * each of them may READ this record — the notification carries what record it
 * is and part of what was said about it, so notifying somebody who cannot open
 * it would disclose both (#228 AC2).
 *
 * One `notify()` per recipient rather than one with several addresses: the
 * dedupe key is per remark and per person, so an edit that re-mentions somebody
 * already told collapses instead of sending twice.
 */
async function notifyMentions(
  row: {
    id: string;
    targetType: string;
    targetId: string;
    body: string;
    organizationId: string | null;
  },
  actor: RemarkActor,
  handles: readonly string[],
): Promise<string[]> {
  if (handles.length === 0) return [];
  const outcome = await resolveMentions(
    handles,
    { targetType: row.targetType, targetId: row.targetId, organizationId: row.organizationId },
    actor.id,
  );
  for (const mention of outcome.delivered) {
    // Named as this recipient reads it: a colleague's name may rest on their address.
    const [author] = [
      ...(await resolveAdminActors([actor.id], staffOf(mention.organizationId))).values(),
    ];
    await notify(
      "remark.mention",
      {
        author: author?.displayName ?? "A colleague",
        targetType: row.targetType,
        targetId: row.targetId,
        remarkId: row.id,
        excerpt: mentionExcerpt(row.body),
      },
      { admin: mention.address, dedupeKey: `remark-mention:${row.id}:${mention.userId}` },
    );
  }
  return outcome.undelivered;
}

/**
 * The remark, if its target is one this caller may read — the first half of
 * the rule for editing and deleting. The second half is the caller's own, in
 * `updateRemark` and `deleteRemark`: **only the author** may do either (T30.76
 * AC4). Another operator holding the same capability — who can read the note,
 * and could read the record before it — is refused, and
 * `test/endpoint/admin/remarks.test.ts` asserts it for both verbs.
 *
 * Narrow on purpose, and not an oversight to widen (#1057). A remark is the
 * back office's record of how a record was handled, attributed to the operator
 * who wrote it — kept even when the customer it names is erased
 * (`personal-data.ts`). A colleague who could reword it would put words under
 * somebody else's name; one who could delete it could remove the account of a
 * decision they disagree with. Both are what the attribution is for.
 *
 * What that costs, decided rather than left open: a note by an operator who has
 * left can no longer be reworded or withdrawn by anybody. It is CORRECTED by
 * replying to it — the thread keeps the note and the correction side by side,
 * which is the record doing its job. The one cost a reply does not answer is a
 * stale PIN, which only its author can lift; that is #1121.
 */
async function loadOwn(id: string, actor: RemarkActor) {
  const row = await prisma.remark.findUnique({ where: { id } });
  if (!row) throw new NotFoundError({ messageKey: "remark.not_found" });
  await assertTargetReadable(row.targetType, row.targetId, actor);
  assertOwnNote(row, actor);
  return row;
}

export async function updateRemark(
  id: string,
  actor: RemarkActor,
  input: { body?: string; isPinned?: boolean },
): Promise<RemarkDTO> {
  const existing = await loadOwn(id, actor);
  // The WORDS are the author's (#1057): a colleague rewording a remark would
  // put words under somebody else's name. The PIN is the record's (#1121): it
  // is how the record's notes are presented, a reply cannot move a pinned note
  // down, and an author who has left would otherwise hold the top of the list
  // for good. So anyone who may read the record may change the pin alone; a
  // request that also carries a body is the author's, as before.
  const pinOnly = input.body === undefined && input.isPinned !== undefined;
  if (existing.authorId !== actor.id && !pinOnly) {
    throw new ForbiddenError({ messageKey: "remark.not_yours" });
  }
  const row = await prisma.remark.update({
    where: { id },
    data: {
      ...(input.body !== undefined ? { body: input.body } : {}),
      ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
    },
  });
  if (input.isPinned !== undefined && input.isPinned !== existing.isPinned) {
    await recordAudit({
      actorId: actor.id,
      organizationId: actor.organizationId,
      action: row.isPinned ? AuditAction.RemarkPin : AuditAction.RemarkUnpin,
      targetType: AuditTargetType.Remark,
      targetId: row.id,
      // The record it sits on and whose words it is — what an operator reading
      // the log needs to find it and to see it was not their own.
      metadata: {
        targetType: row.targetType,
        targetId: row.targetId,
        authorId: row.authorId,
      },
    });
  }

  // Only the handles the edit ADDED (#228 AC6). Derived from the pre-edit body
  // rather than from a stored mention set: the previous body is already in hand
  // here, and storing the set would be a second copy of a fact the text already
  // carries — one that would go stale the first time a remark was edited by a
  // path that forgot to update it.
  const added =
    input.body === undefined
      ? []
      : parseMentions(input.body).filter(
          (handle) => !parseMentions(existing.body).includes(handle),
        );
  const mentions = await notifyMentions(row, actor, added);

  const actors = await resolveAdminActors([row.authorId]);
  return { ...toDTO(row, actors), mentionsNotDelivered: mentions };
}

export async function deleteRemark(id: string, actor: RemarkActor): Promise<void> {
  const existing = await loadOwn(id, actor);
  if (existing.authorId !== actor.id) {
    throw new ForbiddenError({ messageKey: "remark.not_yours" });
  }
  // The remark and every answer under it, at any depth, in ONE transaction:
  // `parentId` is a plain column, so deleting the remark alone left answers
  // whose parent was gone. Walked level by level from the remark, on its own
  // record, so no other thread is reached. Whoever wrote the answers, they were
  // written under this note and go with it; the audit row says how many.
  const answersDeleted = await prisma.$transaction(async (tx) => {
    const doomed: string[] = [id];
    let frontier = [id];
    while (frontier.length > 0) {
      const children = await tx.remark.findMany({
        where: {
          targetType: existing.targetType,
          targetId: existing.targetId,
          parentId: { in: frontier },
        },
        select: { id: true },
      });
      frontier = children.map((child) => child.id).filter((child) => !doomed.includes(child));
      doomed.push(...frontier);
    }
    await tx.remark.deleteMany({ where: { id: { in: doomed } } });
    return doomed.length - 1;
  });
  await recordAudit({
    actorId: actor.id,
    organizationId: actor.organizationId,
    action: AuditAction.RemarkDelete,
    targetType: AuditTargetType.Remark,
    targetId: id,
    metadata: {
      targetType: existing.targetType,
      targetId: existing.targetId,
      answersDeleted,
    },
  });
}

/**
 * A whole thread, in one indexed query (AC1).
 *
 * `threadRootId` is on every row of a chain, so this is a single lookup rather
 * than a recursive walk — which is the entire reason the column exists.
 *
 * Asked with ANY remark in the thread, it answers the whole thread (#1056). The
 * id is resolved to its root first: nothing carries a reply's id as its
 * `threadRootId`, so a reply's id used to match itself alone and answer a 200
 * thread of one — indistinguishable from a real thread with one remark, and
 * exactly how a caller arrives from a mention, which carries the reply's id.
 * The target check runs on the remark asked for, and a reply is always written
 * on its parent's own record, so the root is never on a record it was not.
 */
export async function readThread(id: string, actor: RemarkActor) {
  const asked = await prisma.remark.findUnique({ where: { id } });
  if (!asked) throw new NotFoundError({ messageKey: "remark.not_found" });
  await assertTargetReadable(asked.targetType, asked.targetId, actor);
  assertOwnNote(asked, actor);
  const rootId = asked.threadRootId ?? asked.id;
  const rows = await prisma.remark.findMany({
    where: {
      AND: [{ OR: [{ id: rootId }, { threadRootId: rootId }] }, ownNotes(asked.targetType, actor)],
    },
    orderBy: { createdAt: "asc" },
  });
  const actors = await resolveAdminActors(rows.map((row) => row.authorId));
  return { remarks: rows.map((row) => toDTO(row, actors)) };
}
