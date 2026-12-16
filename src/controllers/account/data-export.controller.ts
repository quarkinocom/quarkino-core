import type { FastifyReply, FastifyRequest } from "fastify";
import {
  collectDataExport,
  latestExportRequest,
  requestDataExport,
} from "../../services/privacy/data-export.service.js";

/**
 * `POST /me/data-export` — ask for a copy of everything held about you.
 *
 * Answers with the request's STATE rather than the data: the bundle is built by
 * a worker and collected separately, so a response that looked like a download
 * would be a promise this endpoint cannot keep.
 */
export async function postDataExport(request: FastifyRequest, reply: FastifyReply) {
  const created = await requestDataExport({ userId: request.user.userId, ipAddress: request.ip });
  return reply.code(202).send({ request: created });
}

/**
 * `GET /me/data-export/:token/download` — collect the file, once.
 *
 * Behind the ordinary session guard as well as the token, which is the point:
 * possession of a link that arrived by email is not proof of anything, and a
 * link that worked without a session would work for whoever the mail was
 * forwarded to.
 */
export async function getDataExportDownload(
  request: FastifyRequest<{ Params: { token: string } }>,
  reply: FastifyReply,
) {
  const file = await collectDataExport(request.params.token, request.user.userId, {
    ipAddress: request.ip,
  });
  return (
    reply
      .header("Content-Disposition", `attachment; filename="${file.filename}"`)
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      // Never cached, anywhere: this is one person's entire account.
      .header("Cache-Control", "private, no-store")
      .type("application/json")
      .send(file.body)
  );
}

/** `GET /me/data-export` — where the caller's most recent request has got to. */
export async function getDataExport(request: FastifyRequest, reply: FastifyReply) {
  return reply.code(200).send({ request: await latestExportRequest(request.user.userId) });
}
