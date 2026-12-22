import type { FastifyReply, FastifyRequest } from "fastify";
import {
  effectiveProfileFieldMetadata,
  profileFieldMetadata,
  settingFieldMetadata,
} from "../../services/fields/metadata.service.js";
import { listFieldOptionSources } from "../../services/fields/option-sources.js";
import { ROOT_ORGANIZATION_ID } from "../../services/organization/constants.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/**
 * Field metadata, one shape per resource (M35 T35.3a): the kernel's surfaces.
 * Content's and engagement's handlers moved with their routes (M76 T76.2).
 */

export async function getSettingFieldMetadata(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  // The acting organisation decides whether a key is read-only to this caller
  // (#153). At the instance there is nothing to override, so there is nothing
  // to be read-only about.
  const organizationId = request.adminUser?.organization?.id ?? null;
  const acting = organizationId === ROOT_ORGANIZATION_ID ? null : organizationId;
  return reply
    .code(200)
    .send(
      await settingFieldMetadata(request.params.key, acting, await resolveRequestLocale(request)),
    );
}

/** The lists a choice field may take its options from (#146). */
export function getOptionSources(_request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ items: listFieldOptionSources() });
}

export async function getProfileFieldMetadata(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send(await profileFieldMetadata(await resolveRequestLocale(request)));
}

/**
 * The person's own effective field set (M35 T34.5c).
 *
 * The same shape an operator reads, because an editor is an editor. What
 * differs is WHICH fields and whether each is required — both per-person
 * (T34.5b) — and neither is a reason for a second document shape.
 */
export async function getMyProfileFieldMetadata(request: FastifyRequest, reply: FastifyReply) {
  // `request.user` is what `fastify.authenticate` populates, and the hook has
  // already refused an unauthenticated caller — the same seam every other /me
  // controller reads.
  return reply
    .code(200)
    .send(
      await effectiveProfileFieldMetadata(
        request.user.userId,
        "profile",
        await resolveRequestLocale(request),
      ),
    );
}
