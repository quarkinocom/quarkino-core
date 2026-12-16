import type { FastifyInstance } from "fastify";
import { getMenuBySlug, getMenusBySlugs } from "../../controllers/menu/menu.controller.js";
import {
  menusQuerySchema,
  publicMenuSchema,
  publicMenusResponseSchema,
  slugParamsSchema,
} from "../../models/menu/menu.schemas.js";
import { errorRef } from "../../models/common.schemas.js";

/**
 * Public menu read — one tokenless, cacheable call the storefront uses to render
 * its navigation. `GET /menus/:slug` returns a single assembled menu; the
 * multi-slug `GET /menus?slugs=header,footer` returns several at once. Only
 * active items (and their subtrees) are included; icons resolve to `/media` URLs.
 */
export default function menuRoutes(fastify: FastifyInstance) {
  const tag = "menus";

  fastify.get<{ Querystring: { slugs?: string } }>(
    "/",
    {
      schema: {
        tags: [tag],
        summary: "Get several menus by slug (e.g. header + footer) in one call",
        operationId: "listPublicMenus",
        description:
          "Answers a keyed object; a slug that names no active menu is omitted rather than " +
          "erroring. At most 10 DISTINCT slugs per request (400 above that, before any lookup). " +
          "No `slugs`, or an empty one, answers `{}` — this endpoint does not list every menu. " +
          "Carries an ETag, so a storefront re-rendering a page gets a 304.",
        querystring: menusQuerySchema,
        response: { 200: publicMenusResponseSchema, 304: { type: "null" }, 400: errorRef },
      },
    },
    getMenusBySlugs,
  );

  fastify.get<{ Params: { slug: string } }>(
    "/:slug",
    {
      schema: {
        tags: [tag],
        summary: "Get one menu (assembled active tree) by slug",
        operationId: "getPublicMenu",
        params: slugParamsSchema,
        response: { 200: publicMenuSchema, 304: { type: "null" }, 404: errorRef },
      },
    },
    getMenuBySlug,
  );
}
