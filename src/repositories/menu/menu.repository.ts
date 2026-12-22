import { prisma } from "../../database/prisma.js";
import { assertPermutation, nextSortOrder } from "../../utils/ordering.js";
import type { Prisma } from "../../generated/prisma/client.js";
import type { MenuLayout, MenuLinkType } from "../../generated/prisma/enums.js";

/**
 * Menu / MenuItem repository — the data foundation for admin-managed storefront
 * navigation. A `Menu` is a slug-addressable tree; `MenuItem` rows form that
 * tree as a plain adjacency list (`parentId` self-ref + `sortOrder`). We load
 * the whole item set for a menu in one query and assemble the tree in memory
 * (service layer), rather than paying a recursive cost per request.
 */

export interface MenuScalarData {
  slug?: string;
  name?: string;
  location?: string | null;
  layout?: MenuLayout;
  locale?: string | null;
  isActive?: boolean;
}

export interface MenuItemScalarData {
  menuId?: string;
  parentId?: string | null;
  label?: string;
  linkType?: MenuLinkType;
  href?: string | null;
  target?: string | null;
  rel?: string | null;
  iconSlug?: string | null;
  iconAssetId?: string | null;
  config?: Prisma.InputJsonValue;
  isActive?: boolean;
}

function toMenuWrite(data: MenuScalarData) {
  return {
    ...(data.slug !== undefined ? { slug: data.slug } : {}),
    ...(data.name !== undefined ? { name: data.name } : {}),
    ...(data.location !== undefined ? { location: data.location } : {}),
    ...(data.layout !== undefined ? { layout: data.layout } : {}),
    ...(data.locale !== undefined ? { locale: data.locale } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
  };
}

function toMenuItemWrite(data: MenuItemScalarData) {
  return {
    ...(data.parentId !== undefined ? { parentId: data.parentId } : {}),
    ...(data.label !== undefined ? { label: data.label } : {}),
    ...(data.linkType !== undefined ? { linkType: data.linkType } : {}),
    ...(data.href !== undefined ? { href: data.href } : {}),
    ...(data.target !== undefined ? { target: data.target } : {}),
    ...(data.rel !== undefined ? { rel: data.rel } : {}),
    ...(data.iconSlug !== undefined ? { iconSlug: data.iconSlug } : {}),
    ...(data.iconAssetId !== undefined ? { iconAssetId: data.iconAssetId } : {}),
    ...(data.config !== undefined ? { config: data.config } : {}),
    ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
    // 🔴 `sortOrder` is deliberately NOT here (#936). An item's position is
    // assigned by `createMenuItem`, moved by `moveMenuItem` and authored by
    // `reorderItems`; a fourth writer is one that writes a position that is a
    // permutation of nothing, and it was the one with no check in front of it.
  };
}

// --- Menu -------------------------------------------------------------

export async function listMenusPage({
  skip,
  take,
  filter,
  orderBy,
}: {
  skip: number;
  take: number;
  /** The list contract's date range and sort (#544 T544.4). */
  filter?: Prisma.MenuWhereInput;
  orderBy?: Prisma.MenuOrderByWithRelationInput[];
}) {
  const where = filter ?? {};
  const [rows, total] = await prisma.$transaction([
    prisma.menu.findMany({ where, orderBy: orderBy ?? { createdAt: "asc" }, skip, take }),
    prisma.menu.count({ where }),
  ]);
  return { rows, total };
}

export function findMenuById(id: string) {
  return prisma.menu.findUnique({ where: { id } });
}

export function findMenuBySlug(slug: string) {
  return prisma.menu.findUnique({ where: { slug } });
}

export function createMenu(data: MenuScalarData & { slug: string; name: string }) {
  return prisma.menu.create({ data: toMenuWrite(data) as Prisma.MenuCreateInput });
}

export function updateMenu(id: string, data: MenuScalarData) {
  return prisma.menu.update({ where: { id }, data: toMenuWrite(data) });
}

export function deleteMenu(id: string) {
  return prisma.menu.delete({ where: { id } });
}

// --- MenuItem ---------------------------------------------------------

/** Every item of a menu, ordered for deterministic tree assembly. */
export function listItems(menuId: string) {
  return prisma.menuItem.findMany({
    where: { menuId },
    orderBy: [{ parentId: "asc" }, { sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

export function findMenuItemById(id: string) {
  return prisma.menuItem.findUnique({ where: { id } });
}

export function createMenuItem(data: MenuItemScalarData & { menuId: string; label: string }) {
  const parentId = data.parentId ?? null;
  // One transaction, because the position is read from the siblings and written
  // beside them, and because that is where `nextSortOrder` takes the lock that
  // makes two parallel creates produce two positions (#936).
  return prisma.$transaction(async (tx) => {
    return tx.menuItem.create({
      data: {
        menuId: data.menuId,
        ...toMenuItemWrite(data),
        // Appended after its last sibling UNDER ITS PARENT — the scope is the
        // pair, not the menu. Three links created in a row used to hold 0,0,0,
        // so the tie was the STARTING state and the first drag reordered a set
        // that already collided.
        sortOrder: await nextSortOrder(tx, tx.menuItem, { menuId: data.menuId, parentId }),
      } as Prisma.MenuItemUncheckedCreateInput,
    });
  });
}

/**
 * Move an item under `newParentId` (or to the root when null) and give it a
 * position at the end of its new siblings (#936) — the #881 rule on the other
 * tree, answered the same way because it is the same question.
 *
 * Its own children move with it by adjacency and keep their positions: they are
 * still each other's siblings and their order was authored. Only the moved item
 * joins a sibling set it was never ordered against.
 *
 * The parent is written HERE and nowhere else, so an item's position and its
 * parent can never be set by two different statements that disagree about which
 * siblings it has.
 */
export function moveMenuItem(
  itemId: string,
  menuId: string,
  newParentId: string | null,
  /** The other fields of the same patch: written in the same transaction (F-409). */
  fields: MenuItemScalarData = {},
) {
  return prisma.$transaction(async (tx) => {
    // The row still holds its OLD parentId, so it is not among the siblings this
    // aggregate sees. The service only calls this when the parent changes.
    const sortOrder = await nextSortOrder(tx, tx.menuItem, { menuId, parentId: newParentId });
    return tx.menuItem.update({
      where: { id: itemId },
      data: { ...toMenuItemWrite(fields), parentId: newParentId, sortOrder },
    });
  });
}

export function updateMenuItem(id: string, data: MenuItemScalarData) {
  return prisma.menuItem.update({ where: { id }, data: toMenuItemWrite(data) });
}

export function deleteMenuItem(id: string) {
  return prisma.menuItem.delete({ where: { id } });
}

/**
 * Persist a new sibling order under one parent: writes `sortOrder = index` for
 * each id, all in one transaction (the `reorderFields` pattern). Scoped by
 * `menuId` so a stray id from another menu updates nothing.
 */
export function reorderItems(menuId: string, parentId: string | null, orderedItemIds: string[]) {
  return prisma.$transaction(async (tx) => {
    const siblings = await tx.menuItem.findMany({
      where: { menuId, parentId },
      select: { id: true },
    });
    assertPermutation(
      siblings.map((row) => row.id),
      orderedItemIds,
      "menu.all_ids_must_be_existing_siblings",
    );
    for (const [index, id] of orderedItemIds.entries()) {
      await tx.menuItem.updateMany({ where: { id, menuId }, data: { sortOrder: index } });
    }
  });
}
