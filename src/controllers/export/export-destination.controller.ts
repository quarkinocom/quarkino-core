import type { FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuditTargetType, recordAudit, AuditAction } from "../../services/audit/audit.service.js";
import {
  createExportDestination,
  deleteExportDestination,
  getExportDestination,
  listExportDestinations,
  updateExportDestination,
  type DestinationActor,
} from "../../services/export/destination.service.js";

/**
 * Delivery destinations (M57 T57.10, #370).
 *
 * ## Every write here is audited, and an EDIT names both values
 *
 * T57.10 AC6: changing a destination's bucket, endpoint or path prefix writes
 * an entry naming what it was and what it became. That is the one edit on this
 * surface that silently redirects a standing disclosure — a nightly file of
 * customers going to a different bucket looks exactly like a nightly file of
 * customers going to the right one, from every screen except this log.
 *
 * The credential is in that entry only as a FINGERPRINT pair. An audit log is
 * the table most widely readable by anybody who may read any of it, and putting
 * a secret in it would undo the sealing one layer up.
 */

function actorFrom(request: FastifyRequest): DestinationActor {
  const admin = request.adminUser!;
  return {
    id: admin.id,
    organizationId: admin.organization.id,
    grants: admin.grants,
  };
}

export async function listDestinationsHandler(request: FastifyRequest, reply: FastifyReply) {
  const destinations = await listExportDestinations(actorFrom(request));
  return reply.code(200).send({ destinations });
}

export async function getDestinationHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const destination = await getExportDestination(request.params.id, actorFrom(request));
  return reply.code(200).send({ destination });
}

export interface CreateDestinationBody {
  label: string;
  endpoint: string;
  region?: string;
  bucket: string;
  pathPrefix?: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export async function createDestinationHandler(
  request: FastifyRequest<{ Body: CreateDestinationBody }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const destination = await createExportDestination(request.body, actor);
  await recordAudit(
    {
      actorId: actor.id,
      action: AuditAction.ExportDestinationCreate,
      targetType: AuditTargetType.ExportDestination,
      targetId: destination.id,
      organizationId: actor.organizationId,
      metadata: {
        label: destination.label,
        endpoint: destination.endpoint,
        bucket: destination.bucket,
        credentialsFingerprint: destination.credentialsFingerprint,
      },
    },
    request.log,
  );
  return reply.code(201).send({ destination });
}

export type UpdateDestinationBody = Partial<CreateDestinationBody>;

export async function updateDestinationHandler(
  request: FastifyRequest<{ Params: { id: string }; Body: UpdateDestinationBody }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  const { destination, changes } = await updateExportDestination(
    request.params.id,
    request.body,
    actor,
  );
  await recordAudit(
    {
      actorId: actor.id,
      action: AuditAction.ExportDestinationUpdate,
      targetType: AuditTargetType.ExportDestination,
      targetId: destination.id,
      organizationId: actor.organizationId,
      // BOTH values per changed field (AC6). "the bucket changed" is not an
      // audit entry anybody can act on six months later.
      // The array is plain data and serialises exactly; Prisma's JSON input type
      // does not accept an interface, so the cast is the honest expression of
      // that rather than a reshaping nobody would maintain.
      metadata: { changes } as unknown as Prisma.InputJsonValue,
    },
    request.log,
  );
  return reply.code(200).send({ destination });
}

export async function deleteDestinationHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  const actor = actorFrom(request);
  await deleteExportDestination(request.params.id, actor);
  await recordAudit(
    {
      actorId: actor.id,
      action: AuditAction.ExportDestinationDelete,
      targetType: AuditTargetType.ExportDestination,
      targetId: request.params.id,
      organizationId: actor.organizationId,
    },
    request.log,
  );
  return reply.code(204).send();
}
