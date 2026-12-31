import { findMenuBySlug, listItems } from "../../repositories/menu/menu.repository.js";
import { findPicturesByIds } from "../../repositories/media/asset.repository.js";
import { toPublicMenu, type PublicMenu } from "../../models/menu/menu.mappers.js";
import { getCachedMenu, setCachedMenu } from "../../lib/cache/menu-cache.js";
import { dependencyToken } from "../../lib/cache/content-page-cache.js";
import { BadRequestError } from "../../utils/app-error.js";

/**
 * Public menu reads. Assembles an active menu's tree into the frontend contract
 * (icons resolved to `/media` URLs, disabled items and their subtrees omitted).
 * An inactive or missing menu resolves to `null` (the controller maps a single
 * miss to 404; a multi-slug miss is simply omitted). Assembled menus are cached
 * in Redis and busted on any admin write (see `bustMenu`), and filed under the
 * assets their icons rendered, which the kernel's asset bust reaches (#1319).
 */

/** One public menu, and the dependency tokens of what it rendered. */
async function assemblePublicMenu(
  slug: string,
  baseUrl: string,
): Promise<{ menu: PublicMenu; dependencies: string[] } | null> {
  const menu = await findMenuBySlug(slug);
  if (!menu || !menu.isActive) return null;
  const items = await listItems(menu.id);
  const assets = new Set<string>();
  const icons = new Set(items.flatMap((item) => (item.iconAssetId ? [item.iconAssetId] : [])));
  const pictures = new Map(
    (await findPicturesByIds([...icons])).map((asset) => [asset.id, asset] as const),
  );
  const assembled = toPublicMenu(menu, items, baseUrl, pictures, (assetId) => assets.add(assetId));
  return {
    menu: assembled,
    dependencies: [...assets].map((assetId) => dependencyToken("asset", assetId)),
  };
}

/** Build one public menu from the database, or null if absent/inactive. */
export async function buildPublicMenu(slug: string, baseUrl: string): Promise<PublicMenu | null> {
  return (await assemblePublicMenu(slug, baseUrl))?.menu ?? null;
}

/**
 * Read a public menu, preferring the Redis cache. A cache hit skips the DB
 * assembly; a miss builds and populates (misses are never cached, so a
 * newly-created menu shows up immediately).
 */
export async function getPublicMenu(slug: string, baseUrl: string): Promise<PublicMenu | null> {
  const cached = await getCachedMenu(slug);
  if (cached) return JSON.parse(cached) as PublicMenu;

  const assembled = await assemblePublicMenu(slug, baseUrl);
  if (!assembled) return null;
  await setCachedMenu(slug, JSON.stringify(assembled.menu), assembled.dependencies);
  return assembled.menu;
}

/**
 * How many menus one request may ask for (#938).
 *
 * Ten, which is more than any storefront needs — a header, a footer, a mobile
 * drawer and a couple of column menus is four or five, and the seed ships four —
 * and small enough that the fan-out below is bounded work rather than a
 * multiplier. The route is public and unauthenticated at 100 requests a minute
 * per address, so an uncapped list was roughly a hundred-thousand-fold
 * amplification of one address's budget against a connection pool a worktree
 * sizes at five.
 *
 * The same shape as `MAX_COMPARE_ENTRIES` next door, and checked in the same
 * place: BEFORE the first lookup, because a cap that runs after the work is a
 * report rather than a bound.
 */
export const MAX_MENU_SLUGS = 10;

/** Resolve several slugs at once into a keyed object; misses are omitted. */
export async function getPublicMenus(
  slugs: string[],
  baseUrl: string,
): Promise<Record<string, PublicMenu>> {
  const unique = [...new Set(slugs.map((s) => s.trim()).filter(Boolean))];
  // Counted AFTER de-duplication, so `header,header,header` is one menu rather
  // than three against the cap — the work is what is bounded, and that is what
  // the request costs.
  if (unique.length > MAX_MENU_SLUGS) {
    throw new BadRequestError({
      messageKey: "menu.too_many_slugs",
      params: { max: MAX_MENU_SLUGS },
    });
  }
  const result: Record<string, PublicMenu> = {};
  await Promise.all(
    unique.map(async (slug) => {
      const menu = await getPublicMenu(slug, baseUrl);
      if (menu) result[slug] = menu;
    }),
  );
  return result;
}
