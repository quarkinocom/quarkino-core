import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  createManualBlock,
  ipBlockOverview,
  liftBlock,
  listIpBlocks,
  type IpBlockListQuery,
  type ManualBlockInput,
} from "../../services/security/ip-block.service.js";
import { invalidateBlockSnapshot } from "../../plugins/abuse-gate.js";
import { countersDegraded } from "../../services/security/degradable-counter.js";
import {
  CROSS_ACTION_THRESHOLD,
  CROSS_ACTION_WINDOW_MINUTES,
  SENSITIVE_ACTIONS,
} from "../../services/security/sensitive-actions.js";

/** The block list an operator works (M47 T47.3d). */
function actor(request: FastifyRequest) {
  const admin = request.adminUser!;
  return { id: admin.id, capabilities: admin.capabilities };
}

export async function getIpBlocks(
  request: FastifyRequest<{ Querystring: IpBlockListQuery }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listIpBlocks(request.query));
}

export async function postIpBlock(
  request: FastifyRequest<{ Body: ManualBlockInput }>,
  reply: FastifyReply,
) {
  const block = await createManualBlock(actor(request), request.body, request.ip);
  // A new block must bite immediately rather than after the snapshot's TTL: an
  // operator blocking an address during an incident is not going to wait.
  invalidateBlockSnapshot();
  return reply.code(201).send(block);
}

export async function postIpBlockLift(
  request: FastifyRequest<{ Params: { id: string }; Body: { note?: string | null } }>,
  reply: FastifyReply,
) {
  const lifted = await liftBlock(
    actor(request),
    request.params.id,
    request.body?.note ?? undefined,
  );
  // T47.3d AC2 — the lift takes effect on the NEXT request, not at the end of
  // the cache window. A block that takes ten seconds to lift is survivable; one
  // that takes an hour is, to the person affected, a block that was not lifted.
  invalidateBlockSnapshot();
  return reply.code(200).send(lifted);
}

export async function getIpBlockOverview(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await ipBlockOverview());
}

/**
 * The declared policies, so an operator can see what will trip and when.
 *
 * Also reports whether the counters are DEGRADED right now (D47.2) — the one
 * piece of state that changes what every threshold on this page actually means,
 * and which would otherwise only be visible in the logs.
 */
export async function getSensitiveActions(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send({
    actions: SENSITIVE_ACTIONS.map((policy) => ({
      key: policy.key,
      label: resolveMessage(policy.labelKey, locale, { fallback: policy.label }),
      labelKey: policy.labelKey,
      threshold: policy.threshold,
      windowMinutes: policy.windowMinutes,
      escalationMinutes: [...policy.escalation.minutes],
      failClosedOnStoreOutage: policy.failClosedOnStoreOutage,
    })),
    crossActionThreshold: CROSS_ACTION_THRESHOLD,
    crossActionWindowMinutes: CROSS_ACTION_WINDOW_MINUTES,
    countersDegraded: countersDegraded(),
  });
}
