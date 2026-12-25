import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  getDivisionPack,
  getDivisionPacks,
  postDivisionPackInstall,
  postDivisionPackUninstall,
} from "../../controllers/geo/admin-division-pack.controller.js";
import {
  divisionPackDetailResponseSchema,
  divisionPackKeyParamsSchema,
  divisionPackListResponseSchema,
  divisionPackRemovalResponseSchema,
  divisionPackSchema,
  divisionPackUninstallQuerySchema,
  divisionPackInstallQuerySchema,
} from "../../models/geo/division-pack.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Division packs: the places below the provinces, a country at a time. The
 * image carries the packs; these routes say which are installed and queue a
 * job to install, update or uninstall one. Gated on `division_packs`, reached
 * by `settings:manage` as the tree itself is.
 */
export default function adminDivisionPackRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("division_packs.list", "division_packs.list");
  const can_view = fastify.requirePermission("division_packs.view", "division_packs.view");
  const can_create = instanceWrite(fastify, "division_packs.create", "division_packs.create");
  const can_destroy = instanceWrite(fastify, "division_packs.destroy", "division_packs.destroy");

  const tag = "admin-division-packs";
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List the packs the image carries, with this instance's install of each",
        operationId: "listDivisionPacks",
        security: sec,
        response: { 200: divisionPackListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getDivisionPacks,
  );

  fastify.get<{ Params: { key: string } }>(
    "/:key",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "One pack, with how many of its places the tree holds and how many are retired",
        operationId: "getDivisionPack",
        security: sec,
        params: divisionPackKeyParamsSchema,
        response: {
          200: divisionPackDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getDivisionPack,
  );

  fastify.post<{ Params: { key: string }; Querystring: { adopt?: boolean } }>(
    "/:key/install",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Queue an install, or an update to the image's version (202)",
        description:
          "An operator's renamed, translated, moved or deleted place is kept; an untouched one " +
          "follows the new version. The provinces with an ISO code are the kernel's, and gain " +
          "only the pack's names in other languages. A place another source holds where the pack " +
          "would put its own stops the install, which writes nothing and lists every such place " +
          "in `install.conflicts`; `adopt=true` takes over the ones a spreadsheet import made.",
        operationId: "installDivisionPack",
        security: sec,
        params: divisionPackKeyParamsSchema,
        querystring: divisionPackInstallQuerySchema,
        response: {
          202: divisionPackSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postDivisionPackInstall,
  );

  fastify.post<{ Params: { key: string }; Querystring: { dryRun?: boolean } }>(
    "/:key/uninstall",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Queue an uninstall (202), or say what it would do (`dryRun=true`, 200)",
        description:
          "A place an address, a shipping zone or a promotion names, or one with a place of no " +
          "pack under it, is retired rather than deleted, with the pack's places above it.",
        operationId: "uninstallDivisionPack",
        security: sec,
        params: divisionPackKeyParamsSchema,
        querystring: divisionPackUninstallQuerySchema,
        response: {
          200: divisionPackRemovalResponseSchema,
          202: divisionPackSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    postDivisionPackUninstall,
  );
}
