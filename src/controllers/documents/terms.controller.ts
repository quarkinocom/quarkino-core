import type { FastifyReply, FastifyRequest } from "fastify";
import { resolveRequestLocale } from "../../i18n/request-locale.js";
import { AuditAction, AuditTargetType, recordAudit } from "../../services/audit/audit.service.js";
import {
  acceptDocument,
  addVersionForAdmin,
  createDocument,
  getCurrentDocument,
  getDocumentForAdmin,
  listDocumentsForAdmin,
  listDocumentsForUser,
  publishVersionForAdmin,
  updateDocumentForAdmin,
  updateVersionForAdmin,
  type DocumentBodies,
} from "../../services/documents/terms.service.js";
import { ForbiddenError } from "../../utils/app-error.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import { deviceIdOf } from "../../utils/session-transport.js";

/**
 * Documents a person accepts (M80 T80.15): the panel's management of documents
 * and their versions, the public read of the current text, and a person's own
 * list and acceptance.
 */

type KeyParams = { key: string };
type VersionParams = { key: string; version: number };
type VersionBody = { bodies?: DocumentBodies; effectiveAt?: string | null };

// ── The panel ────────────────────────────────────────────────────────────────

export async function getTermsDocuments(
  request: FastifyRequest<{ Querystring: ListQueryInput }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await listDocumentsForAdmin(request.query));
}

export async function getTermsDocument(
  request: FastifyRequest<{ Params: KeyParams }>,
  reply: FastifyReply,
) {
  return reply.code(200).send(await getDocumentForAdmin(request.params.key));
}

export async function postTermsDocument(
  request: FastifyRequest<{
    Body: { key: string; title: string; isRequired?: boolean; requiredAtRegistration?: boolean };
  }>,
  reply: FastifyReply,
) {
  const document = await createDocument(request.body);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.TermsDocumentCreate,
      targetType: AuditTargetType.TermsDocument,
      targetId: document.key,
      metadata: {
        isRequired: document.isRequired,
        requiredAtRegistration: document.requiredAtRegistration,
      },
    },
    request.log,
  );
  return reply.code(201).send(document);
}

export async function patchTermsDocument(
  request: FastifyRequest<{
    Params: KeyParams;
    Body: { title?: string; isRequired?: boolean; requiredAtRegistration?: boolean };
  }>,
  reply: FastifyReply,
) {
  const document = await updateDocumentForAdmin(request.params.key, request.body);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.TermsDocumentUpdate,
      targetType: AuditTargetType.TermsDocument,
      targetId: document.key,
      // Whether a document is required decides who is let through a guarded
      // route, so the trail says what it was set to.
      // So does whether a new account can be made without it (#1377).
      metadata: {
        changed: Object.keys(request.body),
        isRequired: document.isRequired,
        requiredAtRegistration: document.requiredAtRegistration,
      },
    },
    request.log,
  );
  return reply.code(200).send(document);
}

export async function postTermsVersion(
  request: FastifyRequest<{ Params: KeyParams; Body: VersionBody & { bodies: DocumentBodies } }>,
  reply: FastifyReply,
) {
  const version = await addVersionForAdmin(request.params.key, request.body);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.TermsVersionWrite,
      targetType: AuditTargetType.TermsDocument,
      targetId: request.params.key,
      metadata: { version: version.version, locales: Object.keys(version.bodies) },
    },
    request.log,
  );
  return reply.code(201).send(version);
}

export async function patchTermsVersion(
  request: FastifyRequest<{ Params: VersionParams; Body: VersionBody }>,
  reply: FastifyReply,
) {
  const version = await updateVersionForAdmin(
    request.params.key,
    request.params.version,
    request.body,
  );
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.TermsVersionWrite,
      targetType: AuditTargetType.TermsDocument,
      targetId: request.params.key,
      metadata: { version: version.version, locales: Object.keys(version.bodies) },
    },
    request.log,
  );
  return reply.code(200).send(version);
}

export async function postTermsVersionPublish(
  request: FastifyRequest<{ Params: VersionParams }>,
  reply: FastifyReply,
) {
  const version = await publishVersionForAdmin(request.params.key, request.params.version);
  await recordAudit(
    {
      actorId: request.user.userId,
      action: AuditAction.TermsVersionPublish,
      targetType: AuditTargetType.TermsDocument,
      targetId: request.params.key,
      metadata: { version: version.version, effectiveAt: version.effectiveAt },
    },
    request.log,
  );
  return reply.code(200).send(version);
}

// ── Everybody ────────────────────────────────────────────────────────────────

export async function getCurrentTermsDocument(
  request: FastifyRequest<{ Params: KeyParams }>,
  reply: FastifyReply,
) {
  const locale = await resolveRequestLocale(request);
  return reply.code(200).send(await getCurrentDocument(request.params.key, locale));
}

// ── The person ───────────────────────────────────────────────────────────────

export async function getMyTermsDocuments(request: FastifyRequest, reply: FastifyReply) {
  reply.header("cache-control", "private, no-store");
  return reply.code(200).send(await listDocumentsForUser(request.user.userId));
}

export async function postAcceptTermsDocument(
  request: FastifyRequest<{ Params: KeyParams; Body: { version: number } }>,
  reply: FastifyReply,
) {
  // An acceptance is the person's own act. A support operator acting as them
  // can do a great deal on their behalf, and not this: the record would say
  // the customer agreed to a text an employee clicked through.
  if (request.impersonatorId) {
    throw new ForbiddenError({ messageKey: "documents.acceptance_is_personal" });
  }
  reply.header("cache-control", "private, no-store");
  const acceptance = await acceptDocument(
    request.user.userId,
    request.params.key,
    request.body.version,
    { ipAddress: request.ip || null, deviceId: deviceIdOf(request) ?? null },
  );
  return reply.code(200).send(acceptance);
}
