import type { FastifyReply, FastifyRequest } from "fastify";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { orgScopeFor } from "../../services/authz/scope.js";
import {
  decideClaimItem,
  inspectClaimItem,
  listClaimQueue,
  raiseClaimAtDesk,
  requireClaim,
  type ClaimScope,
} from "../../services/order/claim/claim.service.js";
import {
  toAdminClaimDetailDTO,
  toAdminClaimDTO,
  toAdminClaimDTOs,
} from "../../services/order/claim/claim.mappers.js";
import { transitionClaim } from "../../services/order/claim/claim-transition.service.js";
import {
  createClaimReason,
  deleteClaimReason,
  listClaimReasonsForAdmin,
  updateClaimReason,
  type ClaimReasonBody,
} from "../../services/order/claim/claim-reason-admin.service.js";
import type { RaiseClaimInput } from "../../services/order/claim/claim.service.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { pageMeta } from "../../utils/pagination.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { claimListContract } from "../../models/claim/claim.schemas.js";
import { listDateContext } from "../../services/settings/report-settings.js";

/**
 * The operator's return queue (M40 T40.1d).
 *
 * Receiving and inspecting a return is real work, and this is the surface it is
 * done on: a queue filterable by state, reason and AGE, a receive step, an
 * inspection recorded per item, and a decision per item. The claim finalises
 * only when every item has an outcome, which the workflow's own guard enforces.
 */

/**
 * 🔒 The acting organisation, and the reach this actor's grants give (#692).
 *
 * `Claim` is scoped through its parent `Order`, so it carries no organisation
 * column of its own and every handler here has to say which organisation it is
 * reading inside — there is nothing on the row for a generic rule to catch.
 *
 * The permission is the one the ROUTE is gated on, so the widening form is
 * `claims.list:all_orgs` for the reads and `claims.process:all_orgs` for the
 * writes: an operator who may work one organisation's returns does not thereby
 * see every organisation's, and a grant that says otherwise has to say it.
 *
 * No membership, no organisation, no widening grant — the root organisation and
 * `own_org`. That is the same fail-closed default `admin-refund-attempt` takes,
 * and it is a default rather than an omission: `orgScopeFor` returns `own_org`
 * for a capability set that holds nothing at all.
 */
function actor(request: FastifyRequest, permission: string): ClaimScope {
  const admin = request.adminUser!;
  return {
    organizationId: admin.organization?.id ?? ROOT_ORGANIZATION_ID,
    orgScope: orgScopeFor(admin.grants, permission),
  };
}

/**
 * What the QUEUE HANDLER reads off the querystring itself.
 *
 * Only those three. `sort`, the date bounds and the page are read by
 * `claimListContract.resolve`, which takes `ListQueryInput` — so naming them
 * here would be a second declaration of a set that already has one, and the
 * second one is the one that goes wrong: it named `raisedAtFrom`/`raisedAtTo`,
 * which the schema has never accepted. The contract derives `raisedFrom` and
 * `raisedTo` from the `raisedAt` column by dropping the `At` (`rangeStem`), and
 * a request carrying the spelling declared here was answered `Unknown field.`
 * (#1031). The index signature is what lets the contract read its own keys;
 * the closed set lives in `claimQueueQuerySchema`, where AJV enforces it.
 */
export interface ClaimQueueQuery extends ListQueryInput {
  stateKey?: string;
  reasonKey?: string;
  minAgeDays?: number;
}

export async function getClaimQueue(
  request: FastifyRequest<{ Querystring: ClaimQueueQuery }>,
  reply: FastifyReply,
) {
  // The shared CONTRACT, so the queue's sort allow-list and its date bounds are
  // the instance's rather than this endpoint's own opinion — and so an
  // unparseable date is refused rather than dropped, which is the defect #544
  // was raised for.
  const dateContext =
    request.query.dateCalendar !== undefined ? await listDateContext() : undefined;
  const { where, orderBy, page } = claimListContract.resolve(request.query, dateContext);
  const scope = actor(request, "claims.list");
  const { rows, total } = await listClaimQueue({
    ...(request.query.stateKey ? { stateKey: request.query.stateKey } : {}),
    ...(request.query.reasonKey ? { reasonKey: request.query.reasonKey } : {}),
    ...(request.query.minAgeDays !== undefined ? { minAgeDays: request.query.minAgeDays } : {}),
    where,
    orderBy,
    skip: page.skip,
    take: page.take,
    ...scope,
  });
  return reply
    .code(200)
    .send({ claims: await toAdminClaimDTOs(rows, scope), ...pageMeta(total, page) });
}

export async function getClaimForAdmin(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const scope = actor(request, "claims.list");
  const claim = await requireClaim(request.params.id, scope);
  return reply.code(200).send({ claim: await toAdminClaimDetailDTO(claim, scope) });
}

interface InspectBody {
  claimItemId: string;
  inspectedReason?: string | null;
  damaged?: boolean;
  condition?: string | null;
}

export async function postInspectClaimItem(
  request: FastifyRequest<{ Params: { id: string }; Body: InspectBody }>,
  reply: FastifyReply,
) {
  const claim = await inspectClaimItem(request.params.id, {
    claimItemId: request.body.claimItemId,
    inspectedReason: request.body.inspectedReason ?? null,
    ...(request.body.damaged !== undefined ? { damaged: request.body.damaged } : {}),
    condition: request.body.condition ?? null,
    ...actor(request, "claims.process"),
  });

  const scope = actor(request, "claims.process");
  return reply.code(200).send({ claim: await toAdminClaimDTO(claim, scope) });
}

interface DecideBody {
  claimItemId: string;
  outcome: "ACCEPTED" | "REJECTED";
  acceptedQty?: number;
  rejectedReason?: string | null;
}

export async function postDecideClaimItem(
  request: FastifyRequest<{ Params: { id: string }; Body: DecideBody }>,
  reply: FastifyReply,
) {
  const claim = await decideClaimItem(request.params.id, {
    claimItemId: request.body.claimItemId,
    outcome: request.body.outcome,
    ...(request.body.acceptedQty !== undefined ? { acceptedQty: request.body.acceptedQty } : {}),
    rejectedReason: request.body.rejectedReason ?? null,
    actorId: request.user.userId,
    ...actor(request, "claims.process"),
  });

  const scope = actor(request, "claims.process");
  return reply.code(200).send({ claim: await toAdminClaimDTO(claim, scope) });
}

interface TransitionBody {
  toStateKey: string;
  note?: string | null;
  notifyUser?: boolean;
  /** Explicit intent, for a transition that guards on it (#1030). */
  confirm?: boolean;
}

export async function postTransitionClaim(
  request: FastifyRequest<{ Params: { id: string }; Body: TransitionBody }>,
  reply: FastifyReply,
) {
  const { claim } = await transitionClaim(
    request.params.id,
    request.body.toStateKey,
    {
      kind: "admin",
      adminUserId: request.user.userId,
      // The transition's own `requiredCapability` is checked against these, so
      // a step an operator may not take is refused by the WORKFLOW rather than
      // by the route — which is what lets an owner move a capability onto a
      // different step without touching code.
      capabilities: request.adminUser?.capabilities ?? new Set<string>(),
      // The organisation the move is made INSIDE, which the capability set
      // does not answer: a transition the workflow permits is still refused
      // when the claim is not this organisation's, and refused as a 404.
      ...actor(request, "claims.process"),
    },
    {
      note: request.body.note ?? null,
      ...(request.body.notifyUser !== undefined ? { notifyUser: request.body.notifyUser } : {}),
      // Passed through so a guarded move is REACHABLE from this door (#1030).
      // `cancel_claim` refuses without it, and until W6.25 the operator had no
      // way to send it: the body schema forbade the field the guard demanded.
      ...(request.body.confirm !== undefined ? { confirm: request.body.confirm } : {}),
    },
  );
  const scope = actor(request, "claims.process");
  return reply.code(200).send({ claim: await toAdminClaimDTO(claim, scope) });
}

/** Open a return for a customer (D6 of #1470). */
export async function postRaiseClaimAtDesk(
  request: FastifyRequest<{ Body: Omit<RaiseClaimInput, "evidenceAssetIds" | "locale"> }>,
  reply: FastifyReply,
) {
  // The claim speaks the order's language, not the operator's: no locale here.
  const claim = await raiseClaimAtDesk(actor(request, "claims.create"), request.body);
  await recordAudit(
    {
      actorId: request.adminUser!.id,
      action: AuditAction.ClaimRaisedAtDesk,
      targetType: AuditTargetType.Claim,
      targetId: claim.id,
      organizationId: claim.order.organizationId,
      metadata: {
        claimNumber: claim.claimNumber,
        orderId: claim.orderId,
        reasonKey: claim.reasonKey,
        items: claim.items.length,
      },
    },
    request.log,
  );
  const scope = actor(request, "claims.create");
  return reply.code(201).send({ claim: await toAdminClaimDTO(claim, scope) });
}

export async function getAdminClaimReasons(_request: FastifyRequest, reply: FastifyReply) {
  return reply.send(await listClaimReasonsForAdmin());
}

export async function postClaimReason(
  request: FastifyRequest<{ Body: ClaimReasonBody }>,
  reply: FastifyReply,
) {
  return reply
    .code(201)
    .send(
      await createClaimReason(request.body, actor(request, "claims.config"), request.adminUser!.id),
    );
}

export async function patchClaimReason(
  request: FastifyRequest<{ Params: { key: string }; Body: Partial<Omit<ClaimReasonBody, "key">> }>,
  reply: FastifyReply,
) {
  return reply.send(
    await updateClaimReason(
      request.params.key,
      request.body,
      actor(request, "claims.config"),
      request.adminUser!.id,
    ),
  );
}

export async function deleteClaimReasonByKey(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  await deleteClaimReason(
    request.params.key,
    actor(request, "claims.config"),
    request.adminUser!.id,
  );
  return reply.code(204).send();
}
