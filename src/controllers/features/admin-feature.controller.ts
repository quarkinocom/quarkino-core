import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getFeatureCatalog,
  setFeature,
  setFeatures,
} from "../../services/features/feature-flags.service.js";

/** The feature catalog with live state (features:manage). */
export async function getAdminFeatures(_request: FastifyRequest, reply: FastifyReply) {
  const features = await getFeatureCatalog();
  return reply.header("cache-control", "private, no-store").code(200).send({ features });
}

/** Toggle one feature (features:manage) — 409 on a core / dependency / policy violation. */
export async function patchAdminFeature(
  request: FastifyRequest<{ Params: { key: string }; Body: { enabled: boolean } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const result = await setFeature(request.params.key, request.body.enabled, { id: admin.id });
  return reply.code(200).send(result);
}

/** Bulk set many features (features:manage), applied in dependency order. */
export async function putAdminFeatures(
  request: FastifyRequest<{ Body: { features: Record<string, boolean> } }>,
  reply: FastifyReply,
) {
  const admin = request.adminUser!;
  const results = await setFeatures(request.body.features, { id: admin.id });
  const succeeded = results.filter((r) => r.ok).length;
  return reply
    .code(200)
    .send({ processed: results.length, succeeded, failed: results.length - succeeded, results });
}
