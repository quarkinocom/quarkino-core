import type { FastifyReply, FastifyRequest } from "fastify";
import {
  AuditAction,
  AuditTargetType,
  recordAudit,
  type AuditActionValue,
} from "../../services/audit/audit.service.js";
import { adminAccess } from "../../services/authz/admin-access.js";
import { assertSpeaksForTheInstance } from "../../services/authz/org-reach.js";
import {
  choosePrivateLocation,
  createLocation,
  listLocations,
  removeLocation,
  storageStatus,
  testLocation,
  updateLocation,
  type LocationInput,
  type LocationPatch,
} from "../../services/storage/storage-admin.service.js";

/**
 * The panel's storage surface (#158, decisions A, F and G).
 *
 * The locations are the INSTANCE's: every organisation's files live in them,
 * so an operator acting for one company may neither read nor change them,
 * whatever their role there grants. Every change and every connection test
 * writes an audit row; a credential appears in it only as a fingerprint.
 */

function forTheInstance(request: FastifyRequest, permission: string): void {
  assertSpeaksForTheInstance(adminAccess(request.adminUser!, permission), "storage.instance_only");
}

function audit(
  request: FastifyRequest,
  action: AuditActionValue,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown>,
) {
  return recordAudit(
    {
      actorId: request.user.userId,
      action,
      targetType,
      targetId,
      metadata: metadata as never,
    },
    request.log,
  );
}

export async function storageStatusHandler(request: FastifyRequest, reply: FastifyReply) {
  forTheInstance(request, "storage.view");
  // A reading of the stores, never something a cache may keep.
  reply.header("cache-control", "no-store");
  return reply.code(200).send(await storageStatus());
}

export async function listStorageLocationsHandler(request: FastifyRequest, reply: FastifyReply) {
  forTheInstance(request, "storage.view");
  return reply.code(200).send({ locations: await listLocations() });
}

export async function createStorageLocationHandler(
  request: FastifyRequest<{ Body: LocationInput }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.config");
  const location = await createLocation(request.body);
  const { accessKeyId: _id, secretAccessKey: _secret, ...settings } = request.body;
  await audit(
    request,
    AuditAction.StorageLocationCreated,
    AuditTargetType.StorageLocation,
    location.name,
    {
      ...settings,
      credentialsFingerprint: location.credentialsFingerprint,
    },
  );
  return reply.code(201).send({ location });
}

export async function updateStorageLocationHandler(
  request: FastifyRequest<{ Params: { name: string }; Body: LocationPatch }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.config");
  const { location, changes } = await updateLocation(request.params.name, request.body);
  if (changes.length > 0) {
    await audit(
      request,
      AuditAction.StorageLocationUpdated,
      AuditTargetType.StorageLocation,
      location.name,
      {
        changes,
      },
    );
  }
  return reply.code(200).send({ location });
}

export async function deleteStorageLocationHandler(
  request: FastifyRequest<{ Params: { name: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.config");
  await removeLocation(request.params.name);
  await audit(
    request,
    AuditAction.StorageLocationDeleted,
    AuditTargetType.StorageLocation,
    request.params.name,
    {},
  );
  return reply.code(204).send();
}

export async function testStorageLocationHandler(
  request: FastifyRequest<{ Params: { name: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.config");
  const result = await testLocation(request.params.name);
  await audit(
    request,
    AuditAction.StorageLocationTested,
    AuditTargetType.StorageLocation,
    result.location,
    {
      ok: result.ok,
      failedAt: !result.put.ok
        ? "put"
        : !result.head.ok
          ? "head"
          : !result.delete.ok
            ? "delete"
            : null,
    },
  );
  return reply.code(200).send(result);
}

export async function setPrivateLocationHandler(
  request: FastifyRequest<{ Body: { location: string | null } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.config");
  const { from, to } = await choosePrivateLocation(request.body.location);
  await audit(request, AuditAction.StoragePrivateLocationSet, AuditTargetType.Storage, "instance", {
    from,
    to,
  });
  reply.header("cache-control", "no-store");
  return reply.code(200).send(await storageStatus());
}
