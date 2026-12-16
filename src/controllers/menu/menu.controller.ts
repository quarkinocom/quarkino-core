import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { getPublicMenu, getPublicMenus } from "../../services/menu/menu-read.service.js";
import { NotFoundError } from "../../utils/app-error.js";

const PUBLIC_CACHE = "public, max-age=300";

function baseUrl(request: FastifyRequest): string {
  return request.server.config.PUBLIC_APP_URL;
}

function etagOf(payload: string): string {
  return `"${createHash("sha256").update(payload).digest("hex").slice(0, 32)}"`;
}

/** GET /menus/:slug — one assembled, active menu tree (404 if absent/inactive). */
export async function getMenuBySlug(
  request: FastifyRequest<{ Params: { slug: string } }>,
  reply: FastifyReply,
) {
  const menu = await getPublicMenu(request.params.slug, baseUrl(request));
  if (!menu) throw new NotFoundError({ messageKey: "menu.menu_not_found" });

  const etag = etagOf(JSON.stringify(menu));
  reply.header("cache-control", PUBLIC_CACHE).header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(menu);
}

/**
 * GET /menus?slugs=header,footer — several menus in one keyed payload.
 *
 * No `slugs`, or an empty one, answers `{}` rather than every menu (#938). A
 * storefront asks for what it renders, and "everything" would be the same
 * unbounded read the cap exists to prevent, arrived at by omission.
 */
export async function getMenusBySlugs(
  request: FastifyRequest<{ Querystring: { slugs?: string } }>,
  reply: FastifyReply,
) {
  const slugs = (request.query.slugs ?? "").split(",");
  const menus = await getPublicMenus(slugs, baseUrl(request));

  // The same ETag its single-menu sibling carries (#938). A storefront fetching
  // header and footer on every page render is the caller this endpoint exists
  // for, and it was the one surface of the pair that could not answer 304 —
  // which made the cheap request the expensive one.
  const etag = etagOf(JSON.stringify(menus));
  reply.header("cache-control", PUBLIC_CACHE).header("etag", etag);
  if (request.headers["if-none-match"] === etag) {
    return reply.code(304).send();
  }
  return reply.code(200).send(menus);
}
