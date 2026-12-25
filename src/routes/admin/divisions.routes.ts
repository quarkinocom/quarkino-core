import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import type { DivisionLevel } from "../../generated/prisma/client.js";
import {
  deleteDivisionHandler,
  getDivisionById,
  getDivisionSearch,
  getDivisions,
  patchDivision,
  patchDivisionMove,
  patchDivisionReorder,
  postDivision,
  putDivisionTranslation,
} from "../../controllers/geo/admin-division.controller.js";
import {
  createDivisionBodySchema,
  divisionListQuerySchema,
  divisionListResponseSchema,
  divisionResponseSchema,
  divisionSearchQuerySchema,
  divisionSearchResponseSchema,
  divisionSiblingsResponseSchema,
  idParamsSchema,
  localeParamsSchema,
  moveDivisionBodySchema,
  reorderDivisionsBodySchema,
  translateDivisionBodySchema,
  updateDivisionBodySchema,
} from "../../models/geo/division.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";
import type {
  CreateDivisionInput,
  UpdateDivisionInput,
} from "../../services/geo/division-admin.service.js";

/**
 * Administering the division tree (M54 T54.4).
 *
 * The seed stops at `PROVINCE`, so this router is the only way the tree ever
 * gains a city. Six verbs, gated on the `divisions` resource — declared in
 * `catalog.ts` and reached by `settings:manage`, which is the grant that already
 * carries the instance's other reference data (currencies, tax, payment
 * methods). A resource no capability expands to answers 403 to everybody
 * including a super-admin, and every "an unauthorised actor is refused" test
 * then passes for the wrong reason (#691) — so the two were written together.
 *
 * Moving is its own route rather than a `parentId` on the PATCH body: a rename
 * must never be able to relocate a subtree because a form posted every field.
 */
export default function adminDivisionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("divisions.list", "divisions.list");
  const can_search = fastify.requirePermission("divisions.search", "divisions.search");
  const can_view = fastify.requirePermission("divisions.view", "divisions.view");
  const can_create = instanceWrite(fastify, "divisions.create", "divisions.create");
  const can_edit = instanceWrite(fastify, "divisions.edit", "divisions.edit");
  const can_destroy = instanceWrite(fastify, "divisions.destroy", "divisions.destroy");

  const tag = "admin-divisions";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{
    Querystring: ListQueryInput & {
      parentId?: string;
      level?: DivisionLevel;
      countryCode?: string;
      isActive?: boolean;
      packKey?: string;
    };
  }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List places (paginated; `parentId=` for the roots)",
        operationId: "listDivisions",
        security: sec,
        querystring: divisionListQuerySchema,
        response: { 200: divisionListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getDivisions,
  );

  fastify.get<{ Querystring: { q: string; level?: DivisionLevel; isActive?: boolean } }>(
    "/search",
    {
      onRequest: can_search,
      schema: {
        tags: [tag],
        summary: "Search places by name in any locale, each with its ancestor path",
        operationId: "searchDivisions",
        security: sec,
        querystring: divisionSearchQuerySchema,
        response: {
          200: divisionSearchResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getDivisionSearch,
  );

  fastify.patch<{ Body: { parentId?: string | null; orderedIds: string[] } }>(
    "/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Reorder one sibling set (or the roots)",
        operationId: "reorderDivisions",
        security: sec,
        body: reorderDivisionsBodySchema,
        response: {
          200: divisionSiblingsResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    patchDivisionReorder,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get one place with its ancestor path",
        operationId: "getDivision",
        security: sec,
        params: idParamsSchema,
        response: {
          200: divisionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getDivisionById,
  );

  fastify.post<{ Body: CreateDivisionInput }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a place under a parent (any level deeper than the parent's)",
        operationId: "createDivision",
        security: sec,
        body: createDivisionBodySchema,
        response: {
          201: divisionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postDivision,
  );

  fastify.patch<{ Params: { id: string }; Body: UpdateDivisionInput }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a place (name, level, coordinates, codes), or retire and restore it",
        operationId: "updateDivision",
        security: sec,
        params: idParamsSchema,
        body: updateDivisionBodySchema,
        response: {
          200: divisionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A rename onto a sibling's name is a 409, as on the create — the
          // unique index is `(parentId, level, name)`. Nothing translated the
          // constraint before #977's census, and neither route declared it.
          409: errorRef,
        },
      },
    },
    patchDivision,
  );

  fastify.patch<{ Params: { id: string }; Body: { parentId: string | null } }>(
    "/:id/move",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Move a place and everything inside it (one transaction)",
        operationId: "moveDivision",
        security: sec,
        params: idParamsSchema,
        body: moveDivisionBodySchema,
        response: {
          200: divisionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // The new parent already holds a place of this name at this level (F-321).
          409: errorRef,
        },
      },
    },
    patchDivisionMove,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a place that contains no others",
        operationId: "deleteDivision",
        security: sec,
        params: idParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // A shipping zone names the place (F-323).
          409: errorRef,
        },
      },
    },
    deleteDivisionHandler,
  );

  fastify.put<{ Params: { id: string; locale: string }; Body: { name: string } }>(
    "/:id/translations/:locale",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Set a place's name for a locale",
        operationId: "setDivisionTranslation",
        security: sec,
        params: localeParamsSchema,
        body: translateDivisionBodySchema,
        response: {
          200: divisionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    putDivisionTranslation,
  );
}
