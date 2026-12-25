import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  deleteItemHandler,
  deleteMenuHandler,
  getMenu,
  getMenus,
  patchItem,
  patchMenu,
  patchReorder,
  postItem,
  postMenu,
} from "../../controllers/menu/admin-menu.controller.js";
import {
  createMenuBodySchema,
  createMenuItemBodySchema,
  idParamsSchema,
  menuDetailResponseSchema,
  menuItemParamsSchema,
  menuItemResponseSchema,
  menuListQuerySchema,
  menuListResponseSchema,
  menuResponseSchema,
  reorderItemsBodySchema,
  updateMenuBodySchema,
  updateMenuItemBodySchema,
} from "../../models/menu/menu.schemas.js";
import { errorRef } from "../../models/common.schemas.js";
import type { PageRequest } from "../../utils/pagination.js";
import type { MenuLayout, MenuLinkType } from "../../generated/prisma/enums.js";

interface MenuBody {
  slug?: string;
  name?: string;
  location?: string | null;
  layout?: MenuLayout;
  locale?: string | null;
  isActive?: boolean;
}
interface ItemBody {
  parentId?: string | null;
  label?: string;
  linkType?: MenuLinkType;
  href?: string | null;
  target?: string | null;
  rel?: string | null;
  iconSlug?: string | null;
  iconAssetId?: string | null;
  config?: Record<string, unknown>;
  isActive?: boolean;
}
type Id = { id: string };
type ItemId = { id: string; itemId: string };

/**
 * Admin menu management — the menus themselves (header, footer, …). Every route
 * is admin-guarded by `menus:manage`; a duplicate slug → 409, a malformed slug
 * → 400 (schema). Item management lives in the sibling `:id/items` router. All
 * mutations are audited.
 */
export default function adminMenuRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const can_list = fastify.requirePermission("menus.list", "menus.list");
  const can_view = fastify.requirePermission("menus.view", "menus.view");
  const can_create = instanceWrite(fastify, "menus.create", "menus.create");
  const can_edit = instanceWrite(fastify, "menus.edit", "menus.edit");
  const can_destroy = instanceWrite(fastify, "menus.destroy", "menus.destroy");

  const tag = "admin-menus";
  const sec = [{ cookieAuth: [] }];

  fastify.get<{ Querystring: PageRequest }>(
    "/",
    {
      onRequest: can_list,
      schema: {
        tags: [tag],
        summary: "List menus (paginated)",
        operationId: "listMenus",
        querystring: menuListQuerySchema,
        security: sec,
        response: { 200: menuListResponseSchema, 400: errorRef, 401: errorRef, 403: errorRef },
      },
    },
    getMenus,
  );

  fastify.get<{ Params: Id }>(
    "/:id",
    {
      onRequest: can_view,
      schema: {
        tags: [tag],
        summary: "Get a menu with its assembled item tree",
        operationId: "getMenu",
        security: sec,
        params: idParamsSchema,
        response: { 200: menuDetailResponseSchema, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    getMenu,
  );

  fastify.post<{ Body: MenuBody & { slug: string; name: string } }>(
    "/",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a menu",
        operationId: "createMenu",
        security: sec,
        body: createMenuBodySchema,
        response: {
          201: menuResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          409: errorRef,
        },
      },
    },
    postMenu,
  );

  fastify.patch<{ Params: Id; Body: MenuBody }>(
    "/:id",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a menu",
        operationId: "updateMenu",
        security: sec,
        params: idParamsSchema,
        body: updateMenuBodySchema,
        response: {
          200: menuResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchMenu,
  );

  fastify.delete<{ Params: Id }>(
    "/:id",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a menu (cascades its items)",
        operationId: "deleteMenu",
        security: sec,
        params: idParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteMenuHandler,
  );

  // --- items ---------------------------------------------------------------

  fastify.patch<{ Params: Id; Body: { parentId?: string | null; orderedItemIds: string[] } }>(
    "/:id/items/reorder",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Reorder items under a parent (or root)",
        operationId: "reorderMenuItems",
        security: sec,
        params: idParamsSchema,
        body: reorderItemsBodySchema,
        response: {
          200: menuDetailResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    patchReorder,
  );

  fastify.post<{ Params: Id; Body: ItemBody & { label: string } }>(
    "/:id/items",
    {
      onRequest: can_create,
      schema: {
        tags: [tag],
        summary: "Create a menu item (optionally under a parent)",
        operationId: "addMenuItem",
        security: sec,
        params: idParamsSchema,
        body: createMenuItemBodySchema,
        response: {
          201: menuItemResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          // The href rules are cross-field (a link TYPE decides what its
          // destination may be) and semantic (a scheme is not a shape), so
          // they are a service-level `ValidationError` — 422 with
          // `details.fields.href`, which is what the panel marks (#939).
          422: errorRef,
        },
      },
    },
    postItem,
  );

  fastify.patch<{ Params: ItemId; Body: ItemBody }>(
    "/:id/items/:itemId",
    {
      onRequest: can_edit,
      schema: {
        tags: [tag],
        summary: "Update a menu item (link, icon, config, disable, reparent)",
        operationId: "updateMenuItem",
        security: sec,
        params: menuItemParamsSchema,
        body: updateMenuItemBodySchema,
        response: {
          200: menuItemResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchItem,
  );

  fastify.delete<{ Params: ItemId }>(
    "/:id/items/:itemId",
    {
      onRequest: can_destroy,
      schema: {
        tags: [tag],
        summary: "Delete a menu item (cascades its subtree)",
        operationId: "deleteMenuItem",
        security: sec,
        params: menuItemParamsSchema,
        response: { 204: { type: "null" }, 401: errorRef, 403: errorRef, 404: errorRef },
      },
    },
    deleteItemHandler,
  );
}
