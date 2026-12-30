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
import {
  cancelMigration,
  chooseWindowLocation,
  getMigration,
  listMigrations,
  requestSourceDeletion,
  startMigration,
  toMigrationDto,
  type StartMigrationInput,
} from "../../services/storage/storage-migration.service.js";
import type { CursorRequest } from "../../utils/cursor.js";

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
  request: FastifyRequest<{ Params: { name: string }; Querystring: { forgetCopies?: boolean } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.config");
  const removed = await removeLocation(request.params.name, {
    forgetCopies: request.query.forgetCopies === true,
  });
  await audit(
    request,
    AuditAction.StorageLocationDeleted,
    AuditTargetType.StorageLocation,
    request.params.name,
    removed.forgotCopies ? removed : {},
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

// --- #158 B: the fallback and mirror locations --------------------------------

async function setWindowLocation(
  request: FastifyRequest<{ Body: { location: string | null } }>,
  reply: FastifyReply,
  role: "fallback" | "mirror",
) {
  forTheInstance(request, "storage.config");
  const { from, to } = await chooseWindowLocation(role, request.body.location);
  await audit(
    request,
    role === "fallback" ? AuditAction.StorageFallbackSet : AuditAction.StorageMirrorSet,
    AuditTargetType.Storage,
    "instance",
    { from, to },
  );
  reply.header("cache-control", "no-store");
  return reply.code(200).send(await storageStatus());
}

export function setFallbackLocationHandler(
  request: FastifyRequest<{ Body: { location: string | null } }>,
  reply: FastifyReply,
) {
  return setWindowLocation(request, reply, "fallback");
}

export function setMirrorLocationHandler(
  request: FastifyRequest<{ Body: { location: string | null } }>,
  reply: FastifyReply,
) {
  return setWindowLocation(request, reply, "mirror");
}

// --- #158 C: migrations between locations -------------------------------------

export async function startStorageMigrationHandler(
  request: FastifyRequest<{ Body: StartMigrationInput }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.process");
  const migration = await startMigration(request.body, request.user.userId);
  await audit(
    request,
    AuditAction.StorageMigrationStarted,
    AuditTargetType.StorageMigration,
    migration.id,
    {
      source: migration.source,
      target: migration.target,
      dryRun: migration.dryRun,
      activate: migration.activate,
    },
  );
  reply.header("cache-control", "no-store");
  return reply.code(202).send({ migration: toMigrationDto(migration) });
}

export async function listStorageMigrationsHandler(
  request: FastifyRequest<{ Querystring: CursorRequest }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.view");
  reply.header("cache-control", "no-store");
  return reply.send(await listMigrations(request.query));
}

export async function getStorageMigrationHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.view");
  reply.header("cache-control", "no-store");
  return reply.send({ migration: await getMigration(request.params.id) });
}

export async function cancelStorageMigrationHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.process");
  const migration = await cancelMigration(request.params.id);
  await audit(
    request,
    AuditAction.StorageMigrationCancelled,
    AuditTargetType.StorageMigration,
    migration.id,
    { status: migration.status },
  );
  reply.header("cache-control", "no-store");
  return reply.send({ migration: toMigrationDto(migration) });
}

export async function deleteMigrationSourceHandler(
  request: FastifyRequest<{ Params: { id: string } }>,
  reply: FastifyReply,
) {
  forTheInstance(request, "storage.destroy");
  const migration = await requestSourceDeletion(request.params.id, request.user.userId);
  await audit(
    request,
    AuditAction.StorageSourceDeletionRequested,
    AuditTargetType.StorageMigration,
    migration.id,
    { source: migration.source, target: migration.target },
  );
  reply.header("cache-control", "no-store");
  return reply.code(202).send({ migration: toMigrationDto(migration) });
}
