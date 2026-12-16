import type { FastifyReply, FastifyRequest } from "fastify";
import {
  contentFieldMetadata,
  specFieldMetadata,
} from "../../services/content/field-metadata.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { fieldAccessForViewer } from "../../services/authz/field-access.js";
import { viewerForAdmin } from "../../services/authz/visibility.js";

/** Field metadata, one shape per resource (M35 T35.3a): content's two surfaces. */

export async function getContentFieldMetadata(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  // 🔒 The document is per ACTOR, not per resource alone (M58 T58.3 AC 4): a
  // field this admin may not read is not in it.
  return reply
    .code(200)
    .send(
      await contentFieldMetadata(
        request.params.key,
        await resolveRequestLocale(request),
        fieldAccessForViewer(request.adminUser ? viewerForAdmin(request.adminUser) : undefined),
      ),
    );
}

export async function getSpecFieldMetadata(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(await specFieldMetadata(request.params.key, await resolveRequestLocale(request)));
}
