import type { FastifyInstance } from "fastify";
import {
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
  setPrivateLocationBodySchema,
  storageConnectionTestResponseSchema,
  storageLocationListResponseSchema,
  storageLocationNameParamsSchema,
  storageLocationResponseSchema,
  storageStatusResponseSchema,
  updateStorageLocationBodySchema,
} from "../../models/storage/storage.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { LocationInput, LocationPatch } from "../../services/storage/storage-admin.service.js";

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
        description:
          "The active and private locations, every configured location with whether a canary " +
          "object answered (at most three seconds each) and how many stored objects of each kind " +
          "its rows name, rows that name no location yet, the fallback and mirror locations, and " +
          "the migration between locations when one exists. Not cached.",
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
      onRequest: fastify.requirePermission(
        "storage.config",
        "PATCH /admin/storage/locations/:name",
      ),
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

  fastify.delete<{ Params: { name: string } }>(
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
        description:
          "Refused while any stored object's row names it (409 `storage.location_holds_objects`) " +
          "or while it is the active, private, fallback or mirror location or an upload rule's " +
          "target (409 `storage.location_in_use`). Audited.",
        security,
        params: storageLocationNameParamsSchema,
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
        description:
          "Any configured location: the panel's, the environment's or the disk. Each step runs " +
          "only if the one before succeeded, and says what the store answered when it refused. " +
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
}
