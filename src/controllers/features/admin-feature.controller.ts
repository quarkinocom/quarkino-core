import { resolveMessage } from "../../i18n/message-catalog.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  getFeatureCatalog,
  setFeature,
  setFeatures,
} from "../../services/features/feature-flags.service.js";
import { featureGroups } from "../../services/features/labels.js";
import { allFeatures } from "../../services/features/registry.js";

/** The values of a refusal, with the comma-joined lists as arrays. */
function listed(params: Record<string, string | number>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...params };
  for (const name of ["dependents", "dependencies"]) {
    const value = params[name];
    if (typeof value === "string") out[name] = value.split(", ");
  }
  return out;
}

/** The feature catalog with live state (features:manage). */
export async function getAdminFeatures(request: FastifyRequest, reply: FastifyReply) {
  const locale = await resolveRequestLocale(request);
  const features = await getFeatureCatalog(locale);
  // The headings of the groups the panel shows them under, in the same language (#20 D14).
  const groups = featureGroups(allFeatures(), locale);
  return reply.header("cache-control", "private, no-store").code(200).send({ features, groups });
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
  const rows = await setFeatures(request.body.features, { id: admin.id });
  const locale = await resolveRequestLocale(request);
  // A refused row reads as the single switch's refusal does: the message in the
  // caller's language, its registered key, and the values it names (F-317).
  const results = rows.map(({ params, errorKey, ...row }) => {
    if (!errorKey) return row;
    return {
      ...row,
      error: resolveMessage(errorKey, locale, { params, fallback: row.error ?? "" }),
      errorKey,
      ...(params ? { details: listed(params) } : {}),
    };
  });
  const succeeded = results.filter((r) => r.ok).length;
  return reply
    .code(200)
    .send({ processed: results.length, succeeded, failed: results.length - succeeded, results });
}
