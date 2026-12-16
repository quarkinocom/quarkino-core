import type { FastifyInstance } from "fastify";
import {
  getDataExport,
  getDataExportDownload,
  postDataExport,
} from "../../controllers/account/data-export.controller.js";
import { dataExportResponseSchema } from "../../models/account/data-export.schemas.js";
import { errorRef, fileResponse } from "../../models/common.schemas.js";
import { buildFreshStepUpGuard } from "../../plugins/step-up-guard.js";

/**
 * A person's right of access, as two endpoints (#547 T547.3a).
 *
 * ## The request is behind an unconditional step-up
 *
 * The same wall impersonation and the email change sit behind. A full export is
 * the single most valuable thing somebody holding a stolen session could ask
 * for, and a session cookie alone is not "reasonable measures to verify the
 * identity of the data subject" (GDPR Recital 64) for a request of that size.
 *
 * ## The READ is not walled, and that is deliberate
 *
 * `GET` reports a status — pending, ready, failed — and carries no data, no
 * token and no link. Walling it would make somebody re-authenticate to learn
 * whether their export had finished, which protects nothing.
 *
 * ## Rate-limited twice, counting different things
 *
 * Per address here, and per ACCOUNT in the service. The first is the crude
 * ceiling every endpoint has; the second is the one that matters, because an
 * office router is one address and a stolen session is one account.
 */
export default function dataExportRoutes(fastify: FastifyInstance) {
  fastify.post(
    "/data-export",
    {
      onRequest: fastify.authenticate,
      preHandler: buildFreshStepUpGuard(fastify),
      config: { rateLimit: { max: 5, timeWindow: "1 hour" } },
      schema: {
        tags: ["profile"],
        summary: "Ask for a copy of the data this instance holds about you",
        operationId: "requestMyDataExport",
        description:
          "Queues the export and answers with its state. The bundle is built by a worker and " +
          "collected separately. Requires a recent re-authentication (step-up), and is limited " +
          "per account as well as per address.",
        security: [{ cookieAuth: [] }],
        response: {
          202: dataExportResponseSchema,
          401: errorRef,
          403: errorRef,
          409: errorRef,
          429: errorRef,
        },
      },
    },
    postDataExport,
  );

  fastify.get(
    "/data-export",
    {
      onRequest: fastify.authenticate,
      schema: {
        tags: ["profile"],
        summary: "Where your most recent data-export request has got to",
        operationId: "getMyDataExport",
        security: [{ cookieAuth: [] }],
        response: { 200: dataExportResponseSchema, 401: errorRef },
      },
    },
    getDataExport,
  );

  fastify.get<{ Params: { token: string } }>(
    "/data-export/:token/download",
    {
      onRequest: fastify.authenticate,
      config: { rateLimit: { max: 20, timeWindow: "1 hour" } },
      schema: {
        tags: ["profile"],
        summary: "Collect a prepared data export, once",
        operationId: "downloadMyDataExport",
        description:
          "Redeems the single-use link from the notification. Requires the caller's own session " +
          "as well as the token — possession of a forwarded email is not proof of identity. The " +
          "link is spent on the first success and every re-presentation is recorded.",
        security: [{ cookieAuth: [] }],
        params: {
          type: "object",
          properties: { token: { type: "string" } },
          required: ["token"],
          additionalProperties: false,
        },
        response: {
          200: fileResponse("application/json", "The export bundle, as a JSON file attachment."),
          401: errorRef,
          404: errorRef,
          410: errorRef,
          429: errorRef,
        },
      },
    },
    getDataExportDownload,
  );
}
