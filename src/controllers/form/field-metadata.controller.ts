import type { FastifyReply, FastifyRequest } from "fastify";
import { formFieldMetadata } from "../../services/form/field-metadata.service.js";
import { resolveRequestLocale } from "../../i18n/request-locale.js";

/** Field metadata, one shape per resource (M35 T35.3a): a form's fields. */

export async function getFormFieldMetadata(
  request: FastifyRequest<{ Params: { key: string } }>,
  reply: FastifyReply,
) {
  return reply
    .code(200)
    .send(
      await formFieldMetadata(
        request.params.key,
        await resolveRequestLocale(request),
        request.adminUser!.organization.id,
      ),
    );
}
