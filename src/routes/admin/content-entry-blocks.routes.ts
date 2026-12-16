import type { FastifyInstance } from "fastify";
import {
  deleteBlock,
  getIncomingRefs,
  patchBlock,
  patchBlockOrder,
  postBlock,
} from "../../controllers/content/content-block-admin.controller.js";
import {
  addBlockBodySchema,
  blockDeleteQuerySchema,
  blockParamsSchema,
  reorderBlocksBodySchema,
  updateBlockBodySchema,
} from "../../models/content/content-block.schemas.js";
import {
  entryIdParamsSchema,
  entryResponseSchema,
} from "../../models/content/content-entry.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * The landing/page block builder: add, reorder, edit, and remove the ordered
 * typed sections of an entry. Each block's `data` is validated against its
 * BLOCK-kind content type. Every route is admin-guarded. Mounted under
 * `/admin/entries` alongside the entry routes.
 */
export default function adminContentEntryBlockRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  /*
   * 🔴 The family is `content.*.*`, and it was `content_types.*` (#1097).
   *
   * The routes gated on `content_types.*` and their handlers computed their
   * organisation reach from `content.*.*` — and `grantCovers("content_types.edit",
   * "content.*.edit")` is false, so those are not two spellings of one thing.
   * `adminAccess(admin, permission)` takes the route's OWN permission precisely
   * because a read and a delete on one resource can have different reach; four
   * write routes were taking their reach from a permission nobody had gated on.
   * Dormant today — no `:all_orgs` grant exists — and armed for the day one
   * does, which is what made it worth closing rather than noting.
   *
   * The routes moved rather than the handlers, because the handlers were right.
   * A block is a section OF AN ENTRY: adding, reordering or removing one
   * changes what that page says, which is authoring. `content_types.*` is the
   * right to decide what a content type IS — its fields, its schema — and a
   * person who may design types is not thereby a person who may rewrite pages.
   * `POST /:id/blocks` takes `edit` rather than `create` for the same reason:
   * the row created is a block, but the thing changed is the entry.
   *
   * `references/incoming` moves with them. It agreed with its handler already
   * and was consistent on the wrong family — a read ABOUT AN ENTRY, in a file
   * of entry routes.
   *
   * Nobody's reach changes today: `content:manage` expands to `content.*` AND
   * `content_types`, so every seeded role holds both families. A hand-minted
   * role granting one without the other would see the difference, which is the
   * whole point of them being different grants.
   */
  const can_edit = fastify.requirePermission("content.*.edit", "content.*.edit");
  const can_destroy = fastify.requirePermission("content.*.destroy", "content.*.destroy");
  const can_view = fastify.requirePermission("content.*.view", "content.*.view");

  fastify.post<{
    Params: { id: string };
    Body: { blockTypeId: string; data: Record<string, unknown> };
  }>(
    "/:id/blocks",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Append a block to an entry's composition",
        operationId: "addEntryBlock",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: addBlockBodySchema,
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    postBlock,
  );

  fastify.patch<{ Params: { id: string }; Body: { blockIds: string[] } }>(
    "/:id/blocks/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Reorder an entry's blocks",
        operationId: "reorderEntryBlocks",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        body: reorderBlocksBodySchema,
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchBlockOrder,
  );

  fastify.patch<{
    Params: { id: string; blockId: string };
    Body: { data: Record<string, unknown> };
  }>(
    "/:id/blocks/:blockId",
    {
      onRequest: can_edit,
      schema: {
        tags: ["admin-content"],
        summary: "Update a block's data",
        operationId: "updateEntryBlock",
        security: [{ cookieAuth: [] }],
        params: blockParamsSchema,
        body: updateBlockBodySchema,
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchBlock,
  );

  fastify.delete<{ Params: { id: string; blockId: string }; Querystring: { force?: boolean } }>(
    "/:id/blocks/:blockId",
    {
      onRequest: can_destroy,
      schema: {
        tags: ["admin-content"],
        summary: "Remove a block (force to confirm removing the rows it contains)",
        operationId: "removeEntryBlock",
        security: [{ cookieAuth: [] }],
        params: blockParamsSchema,
        querystring: blockDeleteQuerySchema,
        response: {
          200: entryResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    deleteBlock,
  );

  fastify.get<{ Params: { id: string } }>(
    "/:id/references/incoming",
    {
      onRequest: can_view,
      schema: {
        tags: ["admin-content"],
        summary: "List the entries that reference this one (reverse lookup)",
        operationId: "listIncomingEntryReferences",
        security: [{ cookieAuth: [] }],
        params: entryIdParamsSchema,
        response: {
          200: {
            type: "object",
            properties: {
              references: {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    fromEntryId: { type: "string" },
                    fromTitle: { type: "string" },
                    fromSlug: { type: "string" },
                    fromStatus: { type: "string" },
                    fieldKey: { type: "string" },
                  },
                },
              },
            },
          },
          401: errorRef,
          403: errorRef,
          // #866. The only operation of the 39 under `/admin/entries/{id}/…`
          // that declared no 404 — and it was the one whose 200 was most
          // dangerous, because an operator reads this list before deleting.
          404: errorRef,
        },
      },
    },
    getIncomingRefs,
  );
}
