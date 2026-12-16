import type { FastifyInstance } from "fastify";
import {
  deleteCollectionById,
  deleteCollectionItem,
  getCollectionItems,
  patchCollectionOrder,
  postCollectionItem,
  getCollectionById,
  getCollections,
  patchCollection,
  postCollection,
} from "../../controllers/content/collection.controller.js";
import {
  addCollectionMemberBodySchema,
  collectionIdParamsSchema,
  collectionItemIdParamsSchema,
  collectionItemListQuerySchema,
  collectionItemListResponseSchema,
  collectionItemResponseSchema,
  reorderCollectionBodySchema,
  collectionListQuerySchema,
  collectionListResponseSchema,
  collectionResponseSchema,
  createCollectionBodySchema,
  updateCollectionBodySchema,
} from "../../models/content/collection.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { CollectionMemberType } from "../../models/content/collection.schemas.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * Curated, ordered sets an editor assembles by hand (M52 T52.3).
 *
 * Gated on `collections.*`, its own resource, reached by `content:manage`. A
 * resource declared in the catalogue and expanded to by no capability answers
 * 403 to everybody including a super-admin — and every "an unauthorised actor
 * is refused" test passes, which is #691 and it shipped. The endpoint tests
 * therefore assert the AUTHORISED half of every verb as well as the refused
 * one.
 */
export default function adminCollectionRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_view = fastify.requirePermission("collections.view", "collections.view");
  const can_list = fastify.requirePermission("collections.list", "collections.list");
  const can_create = fastify.requirePermission("collections.create", "collections.create");
  const can_edit = fastify.requirePermission("collections.edit", "collections.edit");
  const can_destroy = fastify.requirePermission("collections.destroy", "collections.destroy");

  fastify.get<{ Querystring: ListQueryInput }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: ["admin-collections"],
        summary: "List the curated collections",
        operationId: "listCollections",
        security: [{ cookieAuth: [] }],
        querystring: collectionListQuerySchema,
        response: {
          200: collectionListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
        },
      },
    },
    getCollections,
  );

  fastify.post<{ Body: { key: string; title: string; purpose?: string | null } }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: ["admin-collections"],
        summary: "Create a collection",
        operationId: "createCollection",
        description:
          "`key` is unique per organisation, not globally: two tenants may both hold " +
          "`homepage-rail`. A duplicate within one organisation is a 409 naming the key.",
        security: [{ cookieAuth: [] }],
        body: createCollectionBodySchema,
        response: {
          201: collectionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postCollection,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-collections"],
        summary: "Read a collection and its members, in stored order",
        operationId: "getCollection",
        description:
          "A collection belonging to another organisation is **not found** rather than " +
          "forbidden, so its existence cannot be probed.",
        security: [{ cookieAuth: [] }],
        params: collectionIdParamsSchema,
        response: {
          200: collectionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getCollectionById,
  );

  fastify.patch<{ Params: { id: string }; Body: { title?: string; purpose?: string | null } }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-collections"],
        summary: "Rename a collection or change its purpose",
        operationId: "updateCollection",
        description:
          "`key` is deliberately not editable: a surface addresses a collection by it, so " +
          "changing it breaks whatever renders it, silently. A new handle is a new collection.",
        security: [{ cookieAuth: [] }],
        params: collectionIdParamsSchema,
        body: updateCollectionBodySchema,
        response: {
          200: collectionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchCollection,
  );

  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-collections"],
        summary: "Delete a collection (its members' records are untouched)",
        operationId: "deleteCollection",
        description:
          "The collection's items go with it by foreign key. The entries, terms and users " +
          "they pointed at do not — a rail is an arrangement OF things, never an owner of them.",
        security: [{ cookieAuth: [] }],
        params: collectionIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteCollectionById,
  );

  // --- membership (M52 T52.4) ----------------------------------------------
  //
  // Their own paginated read rather than an array on the collection: a rail may
  // hold a thousand things, and an unbounded array in a response is the defect
  // #730 describes for taxonomy trees — fine until the day the response and
  // whatever caches it are both the problem (#553 AC 11).

  fastify.get<{ Params: { id: string }; Querystring: { page?: number; pageSize?: number } }>(
    "/:id/items",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-collections"],
        summary: "List a collection's members, in the editor's order",
        operationId: "listCollectionItems",
        description:
          "Ordered by `position`, which is unique within a collection and therefore a total " +
          "order needing no tiebreaker. There is no `sort`: a curated rail sorted by anything " +
          "else is not the thing the editor arranged.",
        security: [{ cookieAuth: [] }],
        params: collectionIdParamsSchema,
        querystring: collectionItemListQuerySchema,
        response: {
          200: collectionItemListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getCollectionItems,
  );

  fastify.post<{
    Params: { id: string };
    Body: { memberType: CollectionMemberType; memberId: string };
  }>(
    "/:id/items",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-collections"],
        summary: "Add an entry, term or user to the end of a collection",
        operationId: "addCollectionItem",
        description:
          "Appends at `MAX(position) + 1` — one insert, so a rail of a thousand things is not " +
          "rewritten because somebody added a thousand-and-first. A member already in the " +
          "collection is a 409 naming its type, never a silent de-duplication. A member that " +
          "does not exist, a dead one, and an entry belonging to another organisation, are " +
          "refused **identically** so existence cannot be probed — a `422` naming `memberId`, " +
          "because the value is in the request body (#1041).",
        security: [{ cookieAuth: [] }],
        params: collectionIdParamsSchema,
        body: addCollectionMemberBodySchema,
        response: {
          201: collectionItemResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
          422: errorRef,
        },
      },
    },
    postCollectionItem,
  );

  fastify.delete<{ Params: { id: string; itemId: string } }>(
    "/:id/items/:itemId",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-collections"],
        summary: "Remove a member, closing the gap it leaves",
        operationId: "removeCollectionItem",
        description:
          "The remaining positions are made contiguous again. A gap is not untidiness: a " +
          "public read renders the stored order, so a hole tells an anonymous caller that " +
          "something used to be there.",
        security: [{ cookieAuth: [] }],
        params: collectionItemIdParamsSchema,
        response: {
          204: { type: "null" },
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    deleteCollectionItem,
  );

  // --- reorder (M52 T52.5) -------------------------------------------------

  fastify.patch<{ Params: { id: string }; Body: { version: string; itemIds: string[] } }>(
    "/:id/order",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-collections"],
        summary: "Apply a whole new order in one request",
        operationId: "reorderCollectionItems",
        description:
          "The arrangement is TOTAL: `itemIds` names every member exactly once, and one that " +
          "omits a member is refused rather than applied to the rest — silently dropping what " +
          "it omitted is the failure this prevents. `version` is the value the collection was " +
          "read with; a stale one is a 409, so two editors dragging at once produce one winner " +
          "and not a blend of both.",
        security: [{ cookieAuth: [] }],
        params: collectionIdParamsSchema,
        body: reorderCollectionBodySchema,
        response: {
          200: collectionResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          409: errorRef,
        },
      },
    },
    patchCollectionOrder,
  );
}
