import { prisma } from "../../database/prisma.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { ConflictError, ForbiddenError, NotFoundError } from "../../utils/app-error.js";
import { hasCapability, type CapabilitySet } from "../authz/capabilities.js";
import { permissionsForCapabilities } from "../authz/permission-resolver.js";
import { permissionGranted } from "../authz/catalog.js";
import { whereForOrg } from "../authz/scope.js";
import { resolveAdminActors, type ActorRef } from "../actor/actor.js";
import { currentActor, storedActorKind } from "../../lib/request-context.js";
import { pageMeta, resolvePage, type PageRequest } from "../../utils/pagination.js";
import { SYSTEM_ACTOR_ID } from "../history/constants.js";
import { AuditAction, AuditTargetType, recordAudit } from "../audit/audit.service.js";
import { notify } from "../notifications/notify.js";
import { contactRecipients } from "../notifications/record-contact.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { storedText } from "../../i18n/stored-text.js";
import {
  TIMELINE_TARGETS,
  isTimelineTarget,
  timelineKind,
  type TimelineTarget,
  type TimelineTargetDefinition,
} from "./registry.js";

/**
 * A record's timeline (M37 T37.2a).
 *
 * Change history says what the DATA did; a timeline says what the WORK did.
 * Orders had one and it works, so this generalises rather than reinvents — and
 * generalising it deliberately did NOT mean migrating it. `order_events` and
 * `case_events` keep their tables and their writers; this reads them through an
 * adapter and merges them with the nodes nothing else was recording.
 *
 * ## The read is two indexed reads, and that is stated rather than hidden
 *
 * `timeline_nodes` is served by `(target_type, target_id, occurred_at)`, and an
 * adapter contributes its own already-indexed read (`order_events` by
 * `(order_id, created_at)`). Merging them in memory is a deliberate choice over
 * a SQL UNION: the union would be one query, but it would also make the
 * adapters a shape the database knows about, and adding a third one would mean
 * editing SQL rather than adding a declaration.
 *
 * The merge is still EXACT under pagination, which is the part worth stating.
 * Each source is asked for its newest `skip + take` rows; the true top
 * `skip + take` of the union is necessarily a subset of the union of those two
 * windows, so sorting and slicing them gives the same page a single ordered
 * query would. `total` is the sum of the two counts. The cost is bounded by the
 * page, never by the table.
 */

export interface TimelineReader {
  capabilities: CapabilitySet;
  organizationId: string;
}

export interface TimelineNodeDTO {
  id: string;
  /** `node` for a row of this table; the adapter's name for a borrowed one. */
  source: "node" | "order_event" | "case_event";
  kind: string;
  type: string;
  label: string;
  occurredAt: string;
  actorId: string | null;
  /**
   * WHO KIND of actor wrote this — `ADMIN`, `CUSTOMER`, `SYSTEM`,
   * `IMPERSONATED` — and `null` when the source table does not record it.
   *
   * 🔴 A node written by the system stores `actorKind: "SYSTEM"` and a sentinel
   * `actorId` with no `User` row behind it. Without this field a client could
   * not tell such a node from one written by an ERASED admin, and rendered the
   * first as the second (#1049) — the same argument the pair below is written
   * from, applied to the adjacent field. The change history, which this surface
   * copied its addressing from, has published `actorKind` since M37 for exactly
   * this reason.
   *
   * `null` only on a BORROWED node whose source records an actor id and not a
   * kind: a `CaseEvent`'s actor is an officer on one path and the applicant on
   * another, and the table does not say which. Inventing `ADMIN` there would be
   * the #1049 mistake pointing the other way.
   */
  actorKind: string | null;
  actor: ActorRef | null;
  payload: unknown;
  /**
   * Whether this node may be confirmed at all, and whether it has been.
   *
   * Both are explicit. A client that had to infer "unconfirmed" from a null
   * date could not tell it apart from a node that is not confirmable, and
   * rendering the second as the first is the mistake AC5 exists to prevent.
   */
  confirmable: boolean;
  confirmedAt: string | null;
  confirmedById: string | null;
  confirmedBy: ActorRef | null;
}

function definitionFor(targetType: string): asserts targetType is TimelineTarget {
  if (!isTimelineTarget(targetType)) {
    throw new NotFoundError({
      messageKey: "timeline.target_not_supported",
      params: { targetType },
    });
  }
}

/** Does the target exist, and may this caller see it? Answered on the TARGET. */
async function assertTargetVisible(
  targetType: TimelineTarget,
  targetId: string,
  reader: TimelineReader,
): Promise<void> {
  const notFound = () => new NotFoundError({ messageKey: "timeline.target_not_found" });
  const org = whereForOrg("own_org", reader.organizationId);
  const found =
    targetType === "order"
      ? await prisma.order.findFirst({ where: { id: targetId, ...org }, select: { id: true } })
      : targetType === "entry"
        ? await prisma.entry.findFirst({ where: { id: targetId, ...org }, select: { id: true } })
        : await prisma.case.findFirst({ where: { id: targetId, ...org }, select: { id: true } });
  if (!found) throw notFound();
}

function assertMayRead(targetType: TimelineTarget, reader: TimelineReader): void {
  const mayRead = TIMELINE_TARGETS[targetType].readCapabilities.some((capability) =>
    hasCapability(reader.capabilities, capability),
  );
  if (!mayRead) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
}

/**
 * Write a node.
 *
 * Refuses an undeclared `(kind, type)` for the target (AC1). The actor comes
 * from the request context, so a worker records the system sentinel rather than
 * a null — same rule as a change record, for the same reason.
 */
export async function recordTimelineNode(
  client: Pick<Prisma.TransactionClient, "timelineNode">,
  targetType: string,
  targetId: string,
  node: { kind: string; type: string; payload?: Prisma.InputJsonValue; occurredAt?: Date },
): Promise<{ id: string }> {
  definitionFor(targetType);
  if (!timelineKind(targetType, node.kind, node.type)) {
    throw new ConflictError({
      messageKey: "timeline.kind_not_declared",
      params: { kind: `${node.kind}.${node.type}`, targetType },
    });
  }
  const actor = currentActor();
  return client.timelineNode.create({
    select: { id: true },
    data: {
      targetType,
      targetId,
      kind: node.kind,
      type: node.type,
      actorId: actor?.id ?? SYSTEM_ACTOR_ID,
      actorKind: actor ? storedActorKind(actor.kind) : "SYSTEM",
      ...(node.payload !== undefined ? { payload: node.payload } : {}),
      ...(node.occurredAt ? { occurredAt: node.occurredAt } : {}),
    },
  });
}

type OwnNodeRow = Prisma.TimelineNodeGetPayload<object>;

/** One declared node as the read returns it; the write answers with the same shape. */
function declaredNodeDTO(
  targetType: TimelineTarget,
  row: OwnNodeRow,
  locale: string,
  actors: ReadonlyMap<string, ActorRef>,
): TimelineNodeDTO {
  const kind = timelineKind(targetType, row.kind, row.type);
  return {
    id: row.id,
    source: "node",
    kind: row.kind,
    type: row.type,
    label: resolveMessage(kind?.labelKey ?? "", locale, { fallback: `${row.kind}.${row.type}` }),
    occurredAt: row.occurredAt.toISOString(),
    actorId: row.actorId,
    actorKind: row.actorKind,
    // `null` for the system sentinel, which `resolveAdminActors` deliberately
    // leaves unresolved rather than tombstoning: `actorKind` is what a client
    // renders an automated step from.
    actor: actors.get(row.actorId) ?? null,
    payload: row.payload ?? null,
    confirmable: kind?.confirmable === true,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    confirmedById: row.confirmedById,
    confirmedBy: row.confirmedById ? (actors.get(row.confirmedById) ?? null) : null,
  };
}

/** The borrowed rows: the tables that were already recording this target's story. */
/**
 * What an order event carries on the operator's timeline: its metadata, and its
 * text in the reader's language and the note a colleague typed, where it has
 * them (#312). The timeline is the operators', so the note belongs here; the
 * customer's tracker reads none of this payload.
 */
function orderEventPayload(row: {
  metadata: unknown;
  message: string | null;
  messageKey: string | null;
  params: unknown;
  note: string | null;
}): Record<string, unknown> | null {
  const text = storedText(row);
  const metadata =
    row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  const payload = {
    ...metadata,
    ...(text ? { message: text } : {}),
    ...(row.note ? { note: row.note } : {}),
  };
  return Object.keys(payload).length > 0 ? payload : null;
}

async function adapterRows(
  targetType: TimelineTarget,
  targetId: string,
  take: number,
): Promise<Omit<TimelineNodeDTO, "label" | "actor" | "confirmedBy">[]> {
  const definition: TimelineTargetDefinition = TIMELINE_TARGETS[targetType];
  const adapter = definition.adapter;
  if (adapter === "order_event") {
    const rows = await prisma.orderEvent.findMany({
      where: { orderId: targetId },
      orderBy: { createdAt: "desc" },
      take,
    });
    return rows.map((row) => ({
      id: row.id,
      source: "order_event" as const,
      // The workflow's own vocabulary, presented under one `kind` so a reader
      // can tell a borrowed node from a declared one without parsing.
      kind: "workflow",
      type: row.type,
      occurredAt: row.createdAt.toISOString(),
      actorId: null,
      // An `OrderEvent` has no actor column at all: every row is written by the
      // order workflow, so the kind is not a guess.
      actorKind: "SYSTEM",
      payload: orderEventPayload(row),
      confirmable: false,
      confirmedAt: null,
      confirmedById: null,
    }));
  }
  if (adapter === "case_event") {
    const rows = await prisma.caseEvent.findMany({
      where: { caseId: targetId },
      orderBy: { createdAt: "desc" },
      take,
    });
    return rows.map((row) => ({
      id: row.id,
      source: "case_event" as const,
      kind: "workflow",
      type: row.type,
      occurredAt: row.createdAt.toISOString(),
      actorId: row.actorId,
      // A `CaseEvent` records WHO and not WHAT KIND — an officer on the admin
      // paths, the applicant on `submitCaseForUser`. `null` says the source
      // cannot answer; only a row with no actor at all is certainly the system.
      actorKind: row.actorId ? null : "SYSTEM",
      payload: row.metadata ?? null,
      confirmable: false,
      confirmedAt: null,
      confirmedById: null,
    }));
  }
  return [];
}

/** How many rows the adapter's table holds for this target, so `total` covers both. */
async function adapterCount(targetType: TimelineTarget, targetId: string): Promise<number> {
  const definition: TimelineTargetDefinition = TIMELINE_TARGETS[targetType];
  if (definition.adapter === "order_event") {
    return prisma.orderEvent.count({ where: { orderId: targetId } });
  }
  if (definition.adapter === "case_event") {
    return prisma.caseEvent.count({ where: { caseId: targetId } });
  }
  return 0;
}

export async function readTimeline(
  targetType: string,
  targetId: string,
  reader: TimelineReader,
  locale: string,
  query: PageRequest = {},
): Promise<{ nodes: TimelineNodeDTO[]; total: number; page: number; pageSize: number }> {
  definitionFor(targetType);
  assertMayRead(targetType, reader);
  await assertTargetVisible(targetType, targetId, reader);

  const page = resolvePage(query);
  // The window each source has to contribute for the merged page to be exact.
  const window = page.skip + page.take;
  const [own, borrowed, ownTotal, borrowedTotal] = await Promise.all([
    prisma.timelineNode.findMany({
      where: { targetType, targetId },
      orderBy: { occurredAt: "desc" },
      take: window,
    }),
    adapterRows(targetType, targetId, window),
    prisma.timelineNode.count({ where: { targetType, targetId } }),
    adapterCount(targetType, targetId),
  ]);

  const actors = await resolveAdminActors([
    ...own.map((row) => row.actorId),
    ...own.map((row) => row.confirmedById),
    ...borrowed.map((row) => row.actorId),
  ]);

  const declared: TimelineNodeDTO[] = own.map((row) =>
    declaredNodeDTO(targetType, row, locale, actors),
  );

  const adapted: TimelineNodeDTO[] = borrowed.map((row) => ({
    ...row,
    // A borrowed node's vocabulary belongs to the table it came from, so its
    // label falls back to its own type rather than inventing a catalog key for
    // every workflow state an operator can define.
    label: resolveMessage(`timeline.${targetType}.workflow.${row.type}`, locale, {
      fallback: row.type,
    }),
    actor: row.actorId ? (actors.get(row.actorId) ?? null) : null,
    confirmedBy: null,
  }));

  const merged = [...declared, ...adapted].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  return {
    nodes: merged.slice(page.skip, page.skip + page.take),
    ...pageMeta(ownTotal + borrowedTotal, page),
  };
}

/**
 * Attest to a node (M37 T37.2b).
 *
 * Gated on the target's CONFIRM permission, not on its read capability:
 * confirming is a claim of responsibility, and being able to look at something
 * is not the same right as vouching for it.
 */
export async function confirmTimelineNode(
  nodeId: string,
  reader: TimelineReader,
  confirmedById: string,
) {
  // 🔴 This lookup runs BEFORE the permission check, and deliberately (#1050).
  //
  // `readTimeline` has the target type in its path, so it can refuse before it
  // looks anything up — and it does. This route has only the node id, and the
  // node is what says which capability governs it, so the order cannot be the
  // same without changing the route. The asymmetry is structural, and it was
  // worth deciding rather than leaving for somebody to "fix" one way or the
  // other and disagree with the tests.
  //
  // It is ACCEPTED here, on the ground that separates this surface from the
  // report catalogue and the importer catalogue, which were closed in the same
  // pass: those two publish a permission-FILTERED list, so a refusal that says
  // "it exists, but no" hands back exactly the set the list withheld. A
  // timeline node id is a cuid and nothing enumerates them; the vocabulary here
  // — the target types, the kinds — is public to every admin. The answer
  // "some node with this id exists" is one an attacker must already possess the
  // id to obtain, so there is no set to recover.
  //
  // The rule and this exemption are written down in
  // `test/endpoint/_meta/catalogue-refusals.test.ts`, which fails if a new
  // catalogue surface arrives undeclared.
  const node = await prisma.timelineNode.findUnique({ where: { id: nodeId } });
  if (!node) throw new NotFoundError({ messageKey: "timeline.node_not_found" });
  definitionFor(node.targetType);
  assertMayRead(node.targetType, reader);
  await assertTargetVisible(node.targetType, node.targetId, reader);

  const held = permissionsForCapabilities(reader.capabilities);
  if (!permissionGranted(held, TIMELINE_TARGETS[node.targetType].confirmPermission)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }

  const kind = timelineKind(node.targetType, node.kind, node.type);
  if (!kind?.confirmable) {
    throw new ConflictError({
      messageKey: "timeline.kind_not_confirmable",
      params: { kind: `${node.kind}.${node.type}` },
    });
  }
  // A second confirmation is refused rather than silently overwriting the
  // first: who attested, and when, is the fact — replacing it would erase the
  // person who is answerable.
  //
  // The refusal is the WRITE's, not the read's (F-311). The read above is a
  // statement old by the time of the write, so two confirmations at once both
  // saw it unconfirmed and the later one replaced the first name. The claim is
  // in the `where`: whoever finds `confirmedAt` already set writes nothing.
  const claimed = await prisma.timelineNode.updateMany({
    where: { id: nodeId, confirmedAt: null },
    data: { confirmedAt: new Date(), confirmedById },
  });
  if (claimed.count === 0) {
    throw new ConflictError({ messageKey: "timeline.already_confirmed" });
  }
  const confirmed = await prisma.timelineNode.findUniqueOrThrow({ where: { id: nodeId } });

  // Confirmation is a claim of responsibility, so it is as auditable as a
  // permission grant (AC4). Best-effort, like every other audit write: a failed
  // audit must not undo the act it records.
  await recordAudit({
    actorId: confirmedById,
    action: AuditAction.TimelineNodeConfirm,
    targetType: AuditTargetType.TimelineNode,
    targetId: nodeId,
    metadata: {
      targetType: node.targetType,
      targetId: node.targetId,
      kind: node.kind,
      type: node.type,
    },
  });

  await notifySubject(node.targetType, node.targetId, kind.labelKey, nodeId);
  return confirmed;
}

/**
 * Tell the record's subject that a step on it was confirmed, where there is one.
 *
 * Only orders have a subject today — the customer who placed it. An entry has
 * an author rather than a subject, and telling an author that their own content
 * was reviewed is a different feature with a different audience, so it is not
 * silently folded in here.
 *
 * The locale is resolved at SEND time from the recipient's own preference,
 * which is the rule notifications already follow: the message is in the
 * language of the person reading it, not of the operator who confirmed.
 */
async function notifySubject(
  targetType: TimelineTarget,
  targetId: string,
  labelKey: string,
  nodeId: string,
): Promise<void> {
  if (targetType !== "order") return;
  const order = await prisma.order.findUnique({
    where: { id: targetId },
    select: { email: true, phone: true, orderNumber: true, userId: true },
  });
  if (!order) return;

  // The customer's own preference; for a guest, who has none, the instance's
  // default language — the order itself records none (F-592). Without it a
  // guest's step was rendered in English whatever the instance speaks.
  const preferred = order.userId
    ? ((await prisma.user.findUnique({ where: { id: order.userId }, select: { locale: true } }))
        ?.locale ?? undefined)
    : undefined;
  const locale = preferred ?? (await getDefaultLocale());

  await notify(
    "timeline.node_confirmed",
    {
      // Rendered in the RECIPIENT's language, not the operator's.
      stepLabel: resolveMessage(labelKey, locale, { fallback: labelKey }),
      reference: order.orderNumber,
    },
    {
      ...contactRecipients(order),
      // `organization` is deliberately absent: it only selects the OPS
      // recipients, and this message goes to the customer.
      // One confirmation, one message, however many times the request is
      // retried — and the key names the NODE, not the kind of step: an order
      // can have two of one kind, and each is its own message (F-312).
      dedupeKey: `timeline-confirm:${nodeId}`,
      locale,
    },
  );
}

/**
 * Record a step on a record's timeline by hand (F-231).
 *
 * For whoever may CONFIRM on the target (the same permission, since recording
 * a step is the other half of vouching for it), of a kind the target declared;
 * the target has to be visible in the acting organisation or it is a 404, as
 * on the read. The optional note is kept in the node's payload for colleagues:
 * the customer's tracker is built from the declared kind and never from it.
 * Audited, like the confirmation.
 */
export async function recordTimelineNodeForAdmin(
  targetType: string,
  targetId: string,
  reader: TimelineReader,
  actor: { id: string },
  input: { kind: string; type: string; note?: string | undefined },
  locale: string,
): Promise<TimelineNodeDTO> {
  definitionFor(targetType);
  const held = permissionsForCapabilities(reader.capabilities);
  if (!permissionGranted(held, TIMELINE_TARGETS[targetType].confirmPermission)) {
    throw new ForbiddenError({ messageKey: "auth.you_do_not_have_permission_to" });
  }
  await assertTargetVisible(targetType, targetId, reader);

  const note = input.note?.trim();
  const { id } = await recordTimelineNode(prisma, targetType, targetId, {
    kind: input.kind,
    type: input.type,
    ...(note ? { payload: { note } } : {}),
  });
  await recordAudit({
    actorId: actor.id,
    action: AuditAction.TimelineNodeRecord,
    targetType: AuditTargetType.TimelineNode,
    targetId: id,
    metadata: { targetType, targetId, kind: input.kind, type: input.type },
  });
  const row = await prisma.timelineNode.findUniqueOrThrow({ where: { id } });
  const actors = await resolveAdminActors([row.actorId]);
  return declaredNodeDTO(targetType, row, locale, actors);
}
