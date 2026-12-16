import type { FastifyReply, FastifyRequest } from "fastify";
import {
  deleteCaseDocumentForUser,
  listCaseDocumentsForUser,
  mintDownloadToken,
  redeemDownloadToken,
  uploadCaseDocument,
} from "../../services/case/case-document.service.js";
import { storageForTarget } from "../../lib/storage/s3-storage.js";
import { safeFilename } from "../media/media.controller.js";
import { isServableToAuthorised } from "../../services/media/scan/resolution.js";
import { BadRequestError, NotFoundError } from "../../utils/app-error.js";

function actor(request: FastifyRequest) {
  return { id: request.user.userId };
}

export async function postCaseDocument(
  request: FastifyRequest<{ Params: { id: string }; Querystring: { type?: string } }>,
  reply: FastifyReply,
) {
  const file = await request.file();
  if (!file) throw new BadRequestError({ messageKey: "media.file_required" });
  const body = await file.toBuffer();
  const type = (request.query.type ?? "other").trim() || "other";
  const doc = await uploadCaseDocument(actor(request), request.params.id, {
    type,
    filename: file.filename,
    mimeType: file.mimetype,
    body,
  });
  return reply.code(201).send(doc);
}

export async function getCaseDocuments(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const result = await listCaseDocumentsForUser(actor(request), request.params.id);
  return reply.header("cache-control", "private, no-store").code(200).send(result);
}

export async function deleteCaseDocument(
  request: FastifyRequest<{ Params: { id: string; docId: string } }>,
  reply: FastifyReply,
) {
  await deleteCaseDocumentForUser(actor(request), request.params.id, request.params.docId);
  return reply.code(204).send();
}

export async function postCaseDocumentToken(
  request: FastifyRequest<{ Params: { id: string; docId: string } }>,
  reply: FastifyReply,
) {
  const grant = await mintDownloadToken(
    actor(request),
    request.params.docId,
    request.ip,
    // #946 — this route names a case too, and the customer path has always
    // scoped by it (`deleteCaseDocumentForUser`). Passing it keeps the two
    // sides of the same URL answering the same way.
    request.params.id,
  );
  return reply.header("cache-control", "private, no-store").code(201).send(grant);
}

/** Stream a case document after redeeming a single-use token — forced-attachment. */
export async function getCaseDocumentDownload(
  request: FastifyRequest<{
    Params: { id: string; docId: string };
    Querystring: { token?: string };
  }>,
  reply: FastifyReply,
) {
  if (!request.query.token)
    throw new BadRequestError({ messageKey: "case.download_token_required" });
  // #894 — the caller, not just the address. The route hooks `authenticate`,
  // so there is always one.
  const { asset } = await redeemDownloadToken(
    request.query.token,
    request.ip,
    request.params.id,
    actor(request),
  );
  // The token established that this person may see this FILE. It says nothing
  // about the bytes, and an infected document is not made safe by its audience
  // being authorised — so the verdict still applies and only the privacy half
  // is waived (M60 T60.6).
  if (!isServableToAuthorised(asset)) {
    throw new NotFoundError({ messageKey: "media.media_not_found" });
  }
  const object = await storageForTarget(asset.storageTarget).getObject(asset.storageKey);
  return reply
    .header("Content-Disposition", `attachment; filename="${safeFilename(asset.originalName)}"`)
    .header("X-Content-Type-Options", "nosniff")
    .header("Content-Security-Policy", "default-src 'none'; sandbox")
    .header("Cache-Control", "private, no-store")
    .type(object.contentType ?? asset.mimeType)
    .send(object.body);
}
