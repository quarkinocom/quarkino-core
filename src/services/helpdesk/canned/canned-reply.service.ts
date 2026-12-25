import type { FastifyBaseLogger } from "fastify";
import type { Prisma } from "../../../generated/prisma/client.js";
import { isUniqueViolation } from "../../../database/unique-violation.js";
import {
  deleteCannedReply,
  findCannedReply,
  findFillContext,
  insertCannedReply,
  isActiveDepartmentOf,
  listCannedReplies,
  updateCannedReply,
  type CannedReplyRow,
} from "../../../repositories/helpdesk/canned-reply.repository.js";
import { HELPDESK_MESSAGE_BODY_MAX } from "../core/message.service.js";
import type { OperatorScope } from "../core/operator-scope.js";
import { AuditAction, recordAudit } from "../../audit/audit.service.js";
import { permissionGranted } from "../../authz/catalog.js";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../../utils/app-error.js";
import { cannedReplyListContract } from "../../../models/helpdesk/canned-replies.schemas.js";
import { fillCannedReply } from "./fill.js";

/**
 * An organisation's canned replies (#182 C11, `ticketing-technical.md` §2.10
 * and §5.3, `shared-foundations.md` §11).
 *
 * ## Who sees which
 *
 * Always one organisation's: the acting one. Within it:
 *
 * - a **personal** reply (an owner) is seen by its owner only, and written by
 *   them with `helpdesk:work`;
 * - a **shared** reply for the whole organisation is seen by anyone working
 *   or configuring its helpdesk;
 * - a **shared** reply limited to a team is seen by that team's members, and
 *   by whoever configures or oversees the organisation's helpdesk.
 *
 * Shared replies are written with `helpdesk:configure` (create, edit,
 * destroy) and audited; a personal one is its owner's own and is not. A reply
 * the caller may not see is the same 404 `helpdesk.canned_reply_not_found` as
 * one that does not exist; one they see and may not change is 403.
 */

/** What the caller holds, read off their grants and their operator scope. */
export interface CannedActor {
  scope: OperatorScope;
  grants: readonly string[];
}

const can = (actor: CannedActor, permission: string) => permissionGranted(actor.grants, permission);
const works = (a: CannedActor) => can(a, "helpdesk_conversations.process");
const configures = (a: CannedActor) => can(a, "helpdesk_settings.view");
const oversees = (a: CannedActor) => a.scope.oversee;

/** Refused before anything is read: nobody who neither works nor configures the helpdesk. */
function assertReader(actor: CannedActor) {
  if (!works(actor) && !configures(actor) && !oversees(actor)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
}

/** The predicate of what the caller sees, inside the acting organisation (above). */
export function cannedVisibleWhere(actor: CannedActor): Prisma.HelpdeskCannedReplyWhereInput {
  const any: Prisma.HelpdeskCannedReplyWhereInput[] = [{ ownerUserId: actor.scope.userId }];
  if (works(actor) || configures(actor) || oversees(actor)) {
    any.push({ ownerUserId: null, departmentId: null });
  }
  if (configures(actor) || oversees(actor)) {
    any.push({ ownerUserId: null, departmentId: { not: null } });
  } else if (works(actor) && actor.scope.departmentIds.length > 0) {
    any.push({ ownerUserId: null, departmentId: { in: [...actor.scope.departmentIds] } });
  }
  return { OR: any };
}

/**
 * What an operator writing on a conversation may use (they hold
 * `helpdesk:work`, which the send asks): their own, the organisation's shared
 * ones, and their teams' (an overseer's: every team's). The list's predicate
 * for a worker, read off the operator scope the send already has.
 */
export function cannedUsableWhere(scope: OperatorScope): Prisma.HelpdeskCannedReplyWhereInput {
  return {
    OR: [
      { ownerUserId: scope.userId },
      { ownerUserId: null, departmentId: null },
      scope.oversee
        ? { ownerUserId: null, departmentId: { not: null } }
        : { ownerUserId: null, departmentId: { in: [...scope.departmentIds] } },
    ],
  };
}

/** A reply as the API answers it, with what the caller may do to it. */
export function cannedReplyView(row: CannedReplyRow, actor: CannedActor) {
  const shared = row.ownerUserId === null;
  return {
    id: row.id,
    shared,
    departmentId: row.departmentId,
    shortcut: row.shortcut,
    title: row.title,
    body: row.body as Record<string, string>,
    editable: shared ? can(actor, "helpdesk_settings.edit") : works(actor),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface CannedReplyListQuery {
  page?: number;
  pageSize?: number;
  sort?: string;
  q?: string;
  kind?: "personal" | "shared";
  departmentId?: string;
  [key: string]: unknown;
}

/** `GET /admin/helpdesk/canned-replies`: a page of what the caller sees. */
export async function listCannedRepliesFor(actor: CannedActor, query: CannedReplyListQuery) {
  assertReader(actor);
  const { where, orderBy, page } = cannedReplyListContract.resolve(query);
  const extra: Prisma.HelpdeskCannedReplyWhereInput[] = [where];
  if (query.kind === "personal") extra.push({ ownerUserId: actor.scope.userId });
  if (query.kind === "shared") extra.push({ ownerUserId: null });
  if (query.departmentId) extra.push({ departmentId: query.departmentId });
  const { rows, total } = await listCannedReplies(
    actor.scope.orgId,
    cannedVisibleWhere(actor),
    { AND: extra },
    orderBy,
    { skip: page.skip, take: page.take },
  );
  return {
    cannedReplies: rows.map((row) => cannedReplyView(row, actor)),
    total,
    page: page.page,
    pageSize: page.pageSize,
  };
}

async function visibleOr404(actor: CannedActor, id: string) {
  const row = await findCannedReply(actor.scope.orgId, id, cannedVisibleWhere(actor));
  if (!row) throw new NotFoundError({ messageKey: "helpdesk.canned_reply_not_found" });
  return row;
}

/** The write a reply needs: its owner's work for a personal one, the configure verb for a shared one. */
function assertWriter(actor: CannedActor, shared: boolean, verb: "create" | "edit" | "destroy") {
  const allowed = shared ? can(actor, `helpdesk_settings.${verb}`) : works(actor);
  if (!allowed) throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
}

async function assertTeam(actor: CannedActor, departmentId: string | null | undefined) {
  if (!departmentId) return;
  if (!(await isActiveDepartmentOf(actor.scope.orgId, departmentId))) {
    throw new ValidationError(
      { departmentId: "helpdesk.department_inactive" },
      { messageKey: "helpdesk.department_inactive" },
    );
  }
}

function shortcutTaken(error: unknown): never {
  if (isUniqueViolation(error)) {
    throw new ConflictError({ messageKey: "helpdesk.canned_shortcut_taken" });
  }
  throw error;
}

function audit(
  actor: CannedActor,
  action: (typeof AuditAction)[keyof typeof AuditAction],
  row: CannedReplyRow,
  metadata: Record<string, unknown>,
  logger?: FastifyBaseLogger,
) {
  return recordAudit(
    {
      actorId: actor.scope.userId,
      action,
      targetType: "helpdesk_canned_reply",
      targetId: row.id,
      organizationId: row.organizationId,
      metadata: { shortcut: row.shortcut, departmentId: row.departmentId, ...metadata },
    },
    logger,
  );
}

export interface CannedReplyInput {
  shortcut: string;
  title: string;
  body: Record<string, string>;
  /** Shared with the organisation (or a team) rather than the caller's own. */
  shared?: boolean;
  departmentId?: string | null;
}

/** `POST /admin/helpdesk/canned-replies`. */
export async function createCannedReply(
  actor: CannedActor,
  input: CannedReplyInput,
  logger?: FastifyBaseLogger,
) {
  const shared = input.shared === true;
  assertWriter(actor, shared, "create");
  if (!shared && input.departmentId) {
    throw new ValidationError(
      { departmentId: "helpdesk.canned_team_needs_shared" },
      { messageKey: "helpdesk.canned_team_needs_shared" },
    );
  }
  await assertTeam(actor, input.departmentId);
  const row = await insertCannedReply({
    organizationId: actor.scope.orgId,
    ownerUserId: shared ? null : actor.scope.userId,
    departmentId: shared ? (input.departmentId ?? null) : null,
    shortcut: input.shortcut,
    title: input.title,
    body: input.body,
    createdById: actor.scope.userId,
  }).catch((error: unknown) => shortcutTaken(error));
  if (shared) await audit(actor, AuditAction.HelpdeskCannedReplyCreated, row, {}, logger);
  return { cannedReply: cannedReplyView(row, actor) };
}

export type CannedReplyPatch = Partial<Omit<CannedReplyInput, "shared">>;

/** `PATCH /admin/helpdesk/canned-replies/{id}`. */
export async function patchCannedReply(
  actor: CannedActor,
  id: string,
  patch: CannedReplyPatch,
  logger?: FastifyBaseLogger,
) {
  assertReader(actor);
  const before = await visibleOr404(actor, id);
  const shared = before.ownerUserId === null;
  assertWriter(actor, shared, "edit");
  if (!shared && patch.departmentId) {
    throw new ValidationError(
      { departmentId: "helpdesk.canned_team_needs_shared" },
      { messageKey: "helpdesk.canned_team_needs_shared" },
    );
  }
  await assertTeam(actor, patch.departmentId);
  const data: Parameters<typeof updateCannedReply>[2] = {};
  if (patch.shortcut !== undefined) data.shortcut = patch.shortcut;
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.body !== undefined) data.body = patch.body;
  if (shared && patch.departmentId !== undefined) data.departmentId = patch.departmentId;
  const after = await updateCannedReply(actor.scope.orgId, id, data).catch((error: unknown) =>
    shortcutTaken(error),
  );
  if (shared) {
    const changed = Object.keys(data);
    await audit(
      actor,
      AuditAction.HelpdeskCannedReplyUpdated,
      after,
      {
        changed,
        ...(data.shortcut !== undefined ? { from: { shortcut: before.shortcut } } : {}),
        ...(data.departmentId !== undefined
          ? { team: { from: before.departmentId, to: after.departmentId } }
          : {}),
      },
      logger,
    );
  }
  return { cannedReply: cannedReplyView(after, actor) };
}

/** `DELETE /admin/helpdesk/canned-replies/{id}`. */
export async function removeCannedReply(
  actor: CannedActor,
  id: string,
  logger?: FastifyBaseLogger,
): Promise<void> {
  assertReader(actor);
  const row = await visibleOr404(actor, id);
  const shared = row.ownerUserId === null;
  assertWriter(actor, shared, "destroy");
  if ((await deleteCannedReply(actor.scope.orgId, id)) === 0) {
    throw new NotFoundError({ messageKey: "helpdesk.canned_reply_not_found" });
  }
  if (shared) {
    await audit(actor, AuditAction.HelpdeskCannedReplyDeleted, row, { title: row.title }, logger);
  }
}

/**
 * The desk's use (#182 C11, D-011 §9.1 `cannedReplyId` on `POST …/messages`):
 * the composer sent a reply's text, as the operator left it, naming the reply
 * it came from; its placeholders are filled from the conversation.
 *
 * The reply must be one the operator sees, of the conversation's own
 * organisation: a reply of the acting organisation is never used on another
 * organisation's conversation (an overseer's intervention), and one they do
 * not see is 404 `helpdesk.canned_reply_not_found`. A body the fill takes past
 * the message limit is 422 `helpdesk.canned_reply_too_long`, on `body`.
 */
export async function fillFromCannedReply(
  scope: OperatorScope,
  conversation: { id: string; organizationId: string },
  cannedReplyId: string,
  body: string,
): Promise<string> {
  if (conversation.organizationId !== scope.orgId) {
    throw new NotFoundError({ messageKey: "helpdesk.canned_reply_not_found" });
  }
  const usable = await findCannedReply(scope.orgId, cannedReplyId, cannedUsableWhere(scope));
  if (!usable) throw new NotFoundError({ messageKey: "helpdesk.canned_reply_not_found" });
  const context = await findFillContext(conversation.organizationId, conversation.id, scope.userId);
  const agentName = [context?.agent?.firstName, context?.agent?.lastName]
    .filter((part): part is string => typeof part === "string" && part.trim() !== "")
    .join(" ");
  const filled = fillCannedReply(body, {
    "requester.name": context?.requesterName ?? null,
    "agent.name": agentName === "" ? null : agentName,
    "conversation.number":
      context?.ticketNumber !== null && context?.ticketNumber !== undefined
        ? String(context.ticketNumber)
        : null,
  });
  if (filled.length > HELPDESK_MESSAGE_BODY_MAX) {
    throw new ValidationError(
      { body: "helpdesk.canned_reply_too_long" },
      { messageKey: "helpdesk.canned_reply_too_long" },
    );
  }
  return filled;
}
