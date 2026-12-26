import type { FastifyInstance } from "fastify";
import { errorRef } from "../../models/common.schemas.js";
import {
  idParamsSchema,
  privateLinkBodySchema,
  privateLinkResponseSchema,
} from "../../models/media/media.schemas.js";
import { mintOwnPrivateLink } from "../../services/media/private-link.service.js";

/**
 * A person's own private files (#178, ADR D-010).
 *
 * 🔒 A capability mint, declared `metered` in `rate-limit-tiers.ts` like the
 * download link beside it. The owner is the session; no part of the request
 * names a person, and a file the caller does not own is the 404 of a file that
 * does not exist (`ownsPrivateFile`).
 */
export default function meMediaRoutes(fastify: FastifyInstance) {
  fastify.post<{ Params: { id: string }; Body: { variant?: string } }>(
    "/media/:id/private-link",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Mint a short-lived link to a private file this account owns",
        operationId: "mintMyPrivateFileLink",
        description:
          "#178. The same signed link `POST /admin/media/{id}/private-link` mints, for a file " +
          "the caller owns: they uploaded it through an upload door (a form field, a comment's " +
          "attachment, a claim's evidence, a module's own field), and every record that uses it " +
          "is theirs. Any other file, including one attached to somebody else's record, is 404. " +
          "A submission's file, a payment receipt and a case document are 409: each is opened " +
          "from its own record. So is a file whose malware check is not done " +
          "(`media.private_link_being_checked`) or did not pass (`media.private_link_withheld`). " +
          "Neither the mint nor the download is audited.",
        security: [{ cookieAuth: [] }],
        params: idParamsSchema,
        body: privateLinkBodySchema,
        response: {
          201: privateLinkResponseSchema,
          400: errorRef,
          401: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    async (request, reply) =>
      reply
        .code(201)
        .header("Cache-Control", "no-store")
        .send(
          await mintOwnPrivateLink(request.user.userId, request.params.id, request.body?.variant),
        ),
  );
}
