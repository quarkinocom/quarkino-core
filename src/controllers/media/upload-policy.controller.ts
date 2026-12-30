import type { FastifyReply, FastifyRequest } from "fastify";
import { adminAccess } from "../../services/authz/admin-access.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import {
  createUploadPolicyDef,
  deleteUploadPolicyDef,
  getUploadPolicy,
  listUploadPolicyDefs,
  patchUploadPolicyDef,
  simulatePolicyUpload,
} from "../../services/media/policy-admin.service.js";
import type { UploadSimulationInput } from "../../services/media/policy-enforcement.js";
import type {
  CreateUploadPolicyBody,
  UpdateUploadPolicyBody,
} from "../../models/media/upload-policy.types.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { regenerationStatus } from "../../services/media/regeneration-status.js";
import { speaksForTheInstance } from "../../services/authz/org-reach.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import { mediaRegenerationQueue } from "../../lib/queue/queues.js";

/** Admin CRUD for upload policies (M36 T36.1d). */

export async function getUploadPolicies(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply
    .code(200)
    .send(
      await listUploadPolicyDefs(
        locale,
        request.query,
        adminAccess(request.adminUser!, "media.list"),
      ),
    );
}

export async function postUploadPolicy(
  request: FastifyRequest<{ Body: CreateUploadPolicyBody }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const policy = await createUploadPolicyDef(request.body, request.user?.userId, locale);
  return reply.code(201).send({ policy });
}

export async function getUploadPolicyById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const reach = adminAccess(request.adminUser!, "media.view");
  const policy = await getUploadPolicy(request.params.id, locale, reach);
  // Counted over every library, as `assetCount` is, so for the same readers.
  const regeneration = speaksForTheInstance(reach)
    ? await regenerationStatus(policy.id)
    : undefined;
  return reply
    .code(200)
    .send({ policy: { ...policy, ...(regeneration === undefined ? {} : { regeneration }) } });
}

/**
 * Would this file be accepted by this policy (M56 T56.3, #213)?
 *
 * `media.view` rather than `media.config`: this discloses what a policy would
 * do, which is what the policy itself already says, and reading a rule is not
 * editing one.
 */
export async function postUploadPolicySimulation(
  request: FastifyRequest<{ Params: { id: string }; Body: UploadSimulationInput }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const result = await simulatePolicyUpload(request.params.id, request.body, locale);
  return reply.code(200).header("content-language", locale).send(result);
}

export async function patchUploadPolicy(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateUploadPolicyBody }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const policy = await patchUploadPolicyDef(
    request.params.id,
    request.body,
    request.user?.userId,
    locale,
  );
  return reply.code(200).send({ policy });
}

export async function deleteUploadPolicyById(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  await deleteUploadPolicyDef(request.params.id, request.user?.userId);
  return reply.code(204).send();
}

/**
 * Rebuild every asset this policy accepted (M36 T36.4b).
 *
 * Queued, not done here: regenerating a library is a sustained CPU load over
 * thousands of images, and an operator who changed a thumbnail width must not
 * be holding an HTTP connection while it happens. The job is resumable and safe
 * to re-run, so a second request is not a second load.
 */
export async function postUploadPolicyRegeneration(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  const policy = await getUploadPolicy(
    request.params.id,
    locale,
    adminAccess(request.adminUser!, "media.config"),
  );
  await mediaRegenerationQueue.add(
    "regenerate",
    { policyId: policy.id, actorId: request.user?.userId },
    // One waiting per policy, and one more after it if the press comes while it
    // runs: a rule changed since may not be the one that pass read. Not a fixed
    // job id: a finished job is kept for a day (a failed one for a week), and an
    // `add` under a kept id adds nothing, so the second rebuild of a day was
    // answered 202 and never ran (#349).
    { deduplication: { id: `regenerate-${policy.id}`, keepLastIfActive: true } },
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.UploadPolicyRegenerate,
      targetType: AuditTargetType.UploadPolicy,
      targetId: policy.id,
      metadata: { key: policy.key, assetCount: policy.assetCount ?? 0 },
    },
    request.log,
  );
  return reply.code(202).send({ policyId: policy.id, assetCount: policy.assetCount ?? 0 });
}
