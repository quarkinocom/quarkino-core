import type { FastifyInstance } from "fastify";
import { instanceOnly } from "../../plugins/instance-guard.js";
import {
  cancelStorageMigrationHandler,
  deleteMigrationSourceHandler,
  getStorageMigrationHandler,
  listStorageMigrationsHandler,
  setFallbackLocationHandler,
  setMirrorLocationHandler,
  startStorageMigrationHandler,
  createStorageLocationHandler,
  deleteStorageLocationHandler,
  listStorageLocationsHandler,
  setPrivateLocationHandler,
  storageStatusHandler,
  testStorageLocationHandler,
  updateStorageLocationHandler,
} from "../../controllers/storage/storage-admin.controller.js";
import {
  createStorageLocationBodySchema,
  deleteStorageLocationQuerySchema,
  setPrivateLocationBodySchema,
  setWindowLocationBodySchema,
  startStorageMigrationBodySchema,
  storageMigrationIdParamsSchema,
  storageMigrationListQuerySchema,
  storageMigrationListResponseSchema,
  storageMigrationResponseSchema,
  storageConnectionTestResponseSchema,
  storageLocationListResponseSchema,
  storageLocationNameParamsSchema,
  storageLocationResponseSchema,
  storageStatusResponseSchema,
  updateStorageLocationBodySchema,
} from "../../models/storage/storage.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { LocationInput, LocationPatch } from "../../services/storage/storage-admin.service.js";
import type { StartMigrationInput } from "../../services/storage/storage-migration.service.js";
import type { CursorRequest } from "../../utils/cursor.js";

/**
 * Where the instance's files are stored (#158, ADR D-010).
 *
 * `storage.view` reads; `storage.config` changes. Both are the instance's: an
 * operator acting for one organisation is refused (`storage.instance_only`).
 * The active location is not set here: it moves only when a migration between
 * locations completes, because a toggle would send new files somewhere the old
 * ones are not.
 */
export default function adminStorageRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const security = [{ cookieAuth: [] }];
  const tags = ["admin-storage"];
  const refused = { 401: errorRef, 403: errorRef };

  fastify.get(
    "/status",
    {
      onRequest: fastify.requirePermission("storage.view", "GET /admin/storage/status"),
      schema: {
        tags,
        summary: "Where files are stored, and whether each store answers",
        operationId: "getStorageStatus",
        "x-instance-only": "all_orgs",
        description:
          "The active and private locations, every configured location with whether a canary " +
          "object answered (at most three seconds each) and how many stored objects of each kind " +
          "its rows name, the upload rules that point at it, rows that name no location yet, the " +
          "fallback and mirror locations, and the migration between locations when one exists. Not cached.",
        security,
        response: { 200: storageStatusResponseSchema, ...refused },
      },
    },
    storageStatusHandler,
  );

  fastify.get(
    "/locations",
    {
      onRequest: fastify.requirePermission("storage.view", "GET /admin/storage/locations"),
      schema: {
        tags,
        summary: "The storage locations configured in the panel",
        operationId: "listStorageLocations",
        "x-instance-only": "all_orgs",
        description:
          "Locations set here replace the environment's of the same name; a name the panel does " +
          "not set is the environment's (`local`, `s3`, `MEDIA_TARGET_<NAME>_*`), listed by the " +
          "status read. Never a credential: each carries a fingerprint of its access key id.",
        security,
        response: { 200: storageLocationListResponseSchema, ...refused },
      },
    },
    listStorageLocationsHandler,
  );

  fastify.post<{ Body: LocationInput }>(
    "/locations",
    {
      onRequest: fastify.requirePermission("storage.config", "POST /admin/storage/locations"),
      schema: {
        tags,
        summary: "Configure an S3-compatible storage location",
        operationId: "createStorageLocation",
        "x-instance-only": "all_orgs",
        description:
          "The credential is sealed on arrival and never returned. A name objects already live " +
          "at (the environment's `s3`, or a named target) may be configured here only with the " +
          "same endpoint and bucket: 409 `storage.location_holds_objects` otherwise. A location " +
          "declared public that holds or receives private files is 409 " +
          "`storage.location_receives_private_files`. Audited.",
        security,
        body: createStorageLocationBodySchema,
        response: {
          201: storageLocationResponseSchema,
          400: errorRef,
          ...refused,
          409: errorRef,
        },
      },
    },
    createStorageLocationHandler,
  );

  fastify.patch<{ Params: { name: string }; Body: LocationPatch }>(
    "/locations/:name",
    {
      onRequest: [
        fastify.requirePermission("storage.config", "PATCH /admin/storage/locations/:name"),
        instanceOnly("storage.config", "storage.instance_only"),
      ],
      schema: {
        tags,
        summary: "Change a storage location",
        operationId: "updateStorageLocation",
        description:
          "Send the `revision` the change was made against; a stale one is 409 " +
          "`common.changed_since_read`. The endpoint and bucket of a location that holds objects " +
          "do not change (409 `storage.location_holds_objects`). The credential moves as a pair. " +
          "Every process uses the new settings within fifteen seconds. Audited, each field from " +
          "and to, a credential as its fingerprint.",
        security,
        params: storageLocationNameParamsSchema,
        body: updateStorageLocationBodySchema,
        response: {
          200: storageLocationResponseSchema,
          400: errorRef,
          ...refused,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    updateStorageLocationHandler,
  );

  fastify.delete<{ Params: { name: string }; Querystring: { forgetCopies?: boolean } }>(
    "/locations/:name",
    {
      onRequest: fastify.requirePermission(
        "storage.config",
        "DELETE /admin/storage/locations/:name",
      ),
      schema: {
        tags,
        summary: "Remove a storage location",
        operationId: "deleteStorageLocation",
        "x-instance-only": "all_orgs",
        description:
          "Refused while any stored object's row names it (409 `storage.location_holds_objects`) " +
          "or while it is the active, private, fallback or mirror location or an upload rule's " +
          "target, or while a migration that is not over names it (409 `storage.location_in_use`). " +
          "One of the `formerMirrors` still holds copies: 409 `storage.location_keeps_copies`, until " +
          "`forgetCopies=true` says to go on without them. Audited.",
        security,
        params: storageLocationNameParamsSchema,
        querystring: deleteStorageLocationQuerySchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          ...refused,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    deleteStorageLocationHandler,
  );

  fastify.post<{ Params: { name: string } }>(
    "/locations/:name/test",
    {
      onRequest: fastify.requirePermission(
        "storage.config",
        "POST /admin/storage/locations/:name/test",
      ),
      schema: {
        tags,
        summary: "Test a storage location: write, look up and delete a canary object",
        operationId: "testStorageLocation",
        "x-instance-only": "all_orgs",
        description:
          "Any configured location: the panel's, the environment's or the disk. A failed " +
          "write stops the test; the delete is tried whatever the lookup answered. Each step says " +
          "what the store answered when it refused. " +
          "200 whether or not the test passed: read `ok`. Audited.",
        security,
        params: storageLocationNameParamsSchema,
        response: {
          200: storageConnectionTestResponseSchema,
          400: errorRef,
          ...refused,
          404: errorRef,
        },
      },
    },
    testStorageLocationHandler,
  );

  fastify.put<{ Body: { location: string | null } }>(
    "/private-location",
    {
      onRequest: fastify.requirePermission("storage.config", "PUT /admin/storage/private-location"),
      schema: {
        tags,
        summary: "Choose where private files and generated documents go",
        operationId: "setStoragePrivateLocation",
        "x-instance-only": "all_orgs",
        description:
          "Private uploads with no target in their rule, and every invoice, export, import and " +
          "personal-data export, go here; null follows the active location. A public location is " +
          "refused (409 `storage.private_location_public`). Moves nothing: every row keeps the " +
          "location it was written to. Answers the status read. Audited.",
        security,
        body: setPrivateLocationBodySchema,
        response: {
          200: storageStatusResponseSchema,
          400: errorRef,
          ...refused,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    setPrivateLocationHandler,
  );

  // --- #158 B: the window around a migration -------------------------------

  fastify.put<{ Body: { location: string | null } }>(
    "/fallback",
    {
      onRequest: fastify.requirePermission("storage.config", "PUT /admin/storage/fallback"),
      schema: {
        tags,
        summary: "Choose where a read goes when a file is missing at its location",
        operationId: "setStorageFallbackLocation",
        "x-instance-only": "all_orgs",
        description:
          "#158 B. For a migration's window: a read whose row's location answers that the object " +
          "is not there (and only that: a refusal or a timeout is reported as it is) is answered " +
          "from this location instead. Every such read is counted in " +
          "`quarkino_storage_fallback_reads_total` and logged; alert on any increase. Null turns " +
          "it off. The active location is refused (409 `storage.window_location_invalid`). Answers " +
          "the status read. Audited.",
        security,
        body: setWindowLocationBodySchema,
        response: {
          200: storageStatusResponseSchema,
          400: errorRef,
          ...refused,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    setFallbackLocationHandler,
  );

  fastify.put<{ Body: { location: string | null } }>(
    "/mirror",
    {
      onRequest: fastify.requirePermission("storage.config", "PUT /admin/storage/mirror"),
      schema: {
        tags,
        summary: "Choose where every write and delete is repeated",
        operationId: "setStorageMirrorLocation",
        "x-instance-only": "all_orgs",
        description:
          "#158 B. Every object written from now on (an upload, a rendition, a generated document, " +
          "a confirmed direct upload) is written here too, and every delete is repeated, so an " +
          "erased file does not survive in the mirror. The primary write is the one that counts: " +
          "a mirror that refuses is counted in `quarkino_storage_mirror_failures_total` and " +
          "logged, never failing the write. Copies nothing written before it was set. A public " +
          "location is refused (409 `storage.mirror_public`), as is the active location. Null " +
          "turns it off: the copies written so far stay there, the location joins `formerMirrors`, and " +
          "a file deleted or erased later is still deleted there. Answers the status read. Audited.",
        security,
        body: setWindowLocationBodySchema,
        response: {
          200: storageStatusResponseSchema,
          400: errorRef,
          ...refused,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    setMirrorLocationHandler,
  );

  // --- #158 C: migrations between locations --------------------------------

  fastify.post<{ Body: StartMigrationInput }>(
    "/migrations",
    {
      onRequest: fastify.requirePermission("storage.process", "POST /admin/storage/migrations"),
      schema: {
        tags,
        summary: "Move every stored file from one location to another",
        operationId: "startStorageMigration",
        "x-instance-only": "all_orgs",
        description:
          "#158 C. Queues a migration the worker runs: every file of every kind whose row names the " +
          "source (originals, renditions, upload staging objects, exports, imports, personal-data " +
          "exports, legal documents) is copied to the target, read back and compared by SHA-256, " +
          "and only then is its row moved. A row that changes while its files copy is taken again. " +
          "Resumable: a restarted job finds only what is left. `dryRun` counts per kind and moves " +
          "nothing. `activate` makes the target the active location once nothing is left (after a " +
          "wait for every process to see it, and a last sweep). The source is never deleted here. " +
          "One migration at a time (409 `storage.migration_in_progress`); two names for one store " +
          "are refused (409 `storage.migration_same_store`), as is a public target while the " +
          "source holds private files (409 `storage.migration_private_to_public`). 202 with the " +
          "migration. Audited, and its end is audited in the name of whoever started it.",
        security,
        body: startStorageMigrationBodySchema,
        response: {
          202: storageMigrationResponseSchema,
          400: errorRef,
          ...refused,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    startStorageMigrationHandler,
  );

  fastify.get<{ Querystring: CursorRequest }>(
    "/migrations",
    {
      onRequest: fastify.requirePermission("storage.view", "GET /admin/storage/migrations"),
      schema: {
        tags,
        summary: "Migrations between locations, newest first",
        operationId: "listStorageMigrations",
        "x-instance-only": "all_orgs",
        description:
          "#158 C. Every migration and dry run, with its progress counters, by cursor. Not cached.",
        security,
        querystring: storageMigrationListQuerySchema,
        response: { 200: storageMigrationListResponseSchema, 400: errorRef, ...refused },
      },
    },
    listStorageMigrationsHandler,
  );

  fastify.get<{ Params: { id: string } }>(
    "/migrations/:id",
    {
      onRequest: fastify.requirePermission("storage.view", "GET /admin/storage/migrations/:id"),
      schema: {
        tags,
        summary: "One migration and its progress",
        operationId: "getStorageMigration",
        "x-instance-only": "all_orgs",
        description:
          "#158 C. Rows found, moved, taken again and failed; objects and bytes copied; per kind for " +
          "a dry run; and the source deletion step. The panel polls it. Not cached.",
        security,
        params: storageMigrationIdParamsSchema,
        response: { 200: storageMigrationResponseSchema, ...refused, 404: errorRef },
      },
    },
    getStorageMigrationHandler,
  );

  fastify.post<{ Params: { id: string } }>(
    "/migrations/:id/cancel",
    {
      onRequest: fastify.requirePermission(
        "storage.process",
        "POST /admin/storage/migrations/:id/cancel",
      ),
      schema: {
        tags,
        summary: "Stop a migration between rows",
        operationId: "cancelStorageMigration",
        "x-instance-only": "all_orgs",
        description:
          "#158 C. A queued migration ends at once. A running one stops before its next row; every row already moved stays moved and " +
          "its files stay at both locations. A migration that is not queued or running is 409 " +
          "`storage.migration_not_running`. Audited.",
        security,
        params: storageMigrationIdParamsSchema,
        response: { 200: storageMigrationResponseSchema, ...refused, 404: errorRef, 409: errorRef },
      },
    },
    cancelStorageMigrationHandler,
  );

  fastify.post<{ Params: { id: string } }>(
    "/migrations/:id/delete-source",
    {
      onRequest: fastify.requirePermission(
        "storage.destroy",
        "POST /admin/storage/migrations/:id/delete-source",
      ),
      schema: {
        tags,
        summary: "Remove an ended migration's copies at the source",
        operationId: "clearStorageMigrationSource",
        "x-instance-only": "all_orgs",
        description:
          "#158 C. The separate, explicit step. Queues a job that removes at the source only the " +
          "keys this migration copied or found already at the target, only where no row at the " +
          "source still names the key, and only after checking the target still holds it. The " +
          "migration has ended, whatever way: `COMPLETED`, `FAILED` or `CANCELLED`. Refused while " +
          "it is queued or running and for a dry run (409 " +
          "`storage.migration_not_completed`), once asked (409 " +
          "`storage.source_deletion_requested`), and while the source is still the active, " +
          "private, fallback or mirror location or an upload rule's target (409 " +
          "`storage.source_in_use`). 202. Audited when asked and when done.",
        security,
        params: storageMigrationIdParamsSchema,
        response: { 202: storageMigrationResponseSchema, ...refused, 404: errorRef, 409: errorRef },
      },
    },
    deleteMigrationSourceHandler,
  );
}
