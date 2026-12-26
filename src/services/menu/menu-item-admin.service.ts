import type { Prisma } from "../../generated/prisma/client.js";
import type { MenuLinkType } from "../../generated/prisma/enums.js";
import { findInstanceAsset } from "../organization/instance-references.js";
import {
  createMenuItem,
  moveMenuItem,
  deleteMenuItem,
  findMenuById,
  findMenuItemById,
  listItems,
  reorderItems,
  updateMenuItem,
  type MenuItemScalarData,
} from "../../repositories/menu/menu.repository.js";
import {
  toMenuDetail,
  toMenuItemNode,
  type MenuDetail,
  type MenuItemNode,
} from "../../models/menu/menu.mappers.js";
import { bustMenu } from "../../lib/cache/menu-cache.js";
import { BadRequestError, NotFoundError, ValidationError } from "../../utils/app-error.js";
import {
  assertIconChoice,
  resolveLinkHref,
  assertPlacement,
  isDescendant,
  subtreeHeight,
} from "./menu-item-validation.js";

export interface CreateMenuItemInput {
  parentId?: string | null;
  label: string;
  linkType?: MenuLinkType;
  href?: string | null;
  target?: string | null;
  rel?: string | null;
  iconSlug?: string | null;
  iconAssetId?: string | null;
  config?: Record<string, unknown>;
  isActive?: boolean;
}

export type UpdateMenuItemInput = Partial<CreateMenuItemInput>;

async function loadMenu(menuId: string) {
  const menu = await findMenuById(menuId);
  if (!menu) throw new NotFoundError({ messageKey: "menu.menu_not_found" });
  return menu;
}

/**
 * An icon asset the caller NAMED, which is §6.3's class: a write naming
 * something the system does not know is a 422 with the field, never a 404 —
 * the resource this request addresses is the menu item, and answering 404 for a
 * body field leaves the panel with no field to mark (#932, #859).
 */
/**
 * A menu item's icon must be an asset the INSTANCE owns (#1112): a menu is the
 * instance's one navigation, and an icon from one organisation's library would
 * put a company's file in everybody's header. This read `findAssetById`, so any
 * organisation's asset passed — and a real id passing where a made-up one did
 * not made it an existence probe. One rule, in `instance-references.ts`.
 */
async function assertAssetExists(iconAssetId: string | null | undefined): Promise<void> {
  if (iconAssetId && !(await findInstanceAsset(iconAssetId))) {
    throw new ValidationError(
      { iconAssetId: "menu.iconassetid_does_not_reference_a_known" },
      { messageKey: "menu.iconassetid_does_not_reference_a_known" },
    );
  }
}

export async function createItemForAdmin(
  menuId: string,
  input: CreateMenuItemInput,
): Promise<MenuItemNode> {
  const menu = await loadMenu(menuId);
  const items = await listItems(menuId);

  const parentId = input.parentId ?? null;
  // A new item is a leaf (height 0); placement checks parent-in-menu + depth.
  assertPlacement(items, parentId, 0);

  const linkType: MenuLinkType = input.linkType ?? "INTERNAL";
  const href = resolveLinkHref(linkType, input.href);
  assertIconChoice(input.iconSlug, input.iconAssetId);
  await assertAssetExists(input.iconAssetId);

  const data: MenuItemScalarData & { menuId: string; label: string } = {
    menuId,
    label: input.label,
    parentId,
    linkType,
    // The RESOLVED href, not the raw input — `resolveLinkHref` removes what a
    // browser removes before judging, so storing the input would leave the
    // decision and the stored value about two different strings.
    href,
    target: input.target ?? null,
    rel: input.rel ?? null,
    iconSlug: input.iconSlug ?? null,
    iconAssetId: input.iconAssetId ?? null,
    ...(input.config !== undefined ? { config: input.config as Prisma.InputJsonValue } : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
  };
  const created = toMenuItemNode(await createMenuItem(data));
  await bustMenu(menu.slug);
  return created;
}

export async function updateItemForAdmin(
  menuId: string,
  itemId: string,
  input: UpdateMenuItemInput,
): Promise<MenuItemNode> {
  const menu = await loadMenu(menuId);
  const items = await listItems(menuId);
  const item = items.find((i) => i.id === itemId);
  if (!item) throw new NotFoundError({ messageKey: "menu.menu_item_not_found" });

  // Resulting link shape (merge patch over current).
  const linkType = input.linkType ?? item.linkType;
  const mergedHref = input.href !== undefined ? input.href : item.href;
  // Judged only when the request changes it (#349), as a redirect's target is: an
  // address stored under an older rule must not refuse a new label, and a form
  // that sends every field back has changed nothing.
  const href =
    linkType === item.linkType && mergedHref === item.href
      ? item.href
      : resolveLinkHref(linkType, mergedHref);

  const iconSlug = input.iconSlug !== undefined ? input.iconSlug : item.iconSlug;
  const iconAssetId = input.iconAssetId !== undefined ? input.iconAssetId : item.iconAssetId;
  assertIconChoice(iconSlug, iconAssetId);
  if (input.iconAssetId !== undefined) await assertAssetExists(input.iconAssetId);

  // Reparenting (a parentId change) re-validates cycles + depth, and then moves
  // the item in ONE place: `moveMenuItem` writes the new parent together with
  // the position it earns under it (#936), and now with the patch's other fields
  // (F-409). The scalar data below never carries `parentId`.
  const moveTo =
    input.parentId !== undefined && input.parentId !== item.parentId
      ? { parentId: input.parentId }
      : null;
  if (moveTo) {
    const newParentId = moveTo.parentId;
    if (newParentId === itemId)
      throw new BadRequestError({ messageKey: "menu.an_item_cannot_be_its_own" });
    if (newParentId && isDescendant(items, newParentId, itemId)) {
      throw new BadRequestError({ messageKey: "menu.cannot_move_an_item_under_its" });
    }
    assertPlacement(items, newParentId, subtreeHeight(items, itemId));
  }

  const data: MenuItemScalarData = {
    ...(input.label !== undefined ? { label: input.label } : {}),
    ...(input.linkType !== undefined ? { linkType: input.linkType } : {}),
    // Written whenever the resolved value differs from the row's, not only when
    // the request mentioned `href`: a `linkType` change alone can renormalise
    // it, and the pair must stay consistent.
    ...(href !== item.href ? { href } : {}),
    ...(input.target !== undefined ? { target: input.target } : {}),
    ...(input.rel !== undefined ? { rel: input.rel } : {}),
    ...(input.iconSlug !== undefined ? { iconSlug: input.iconSlug } : {}),
    ...(input.iconAssetId !== undefined ? { iconAssetId: input.iconAssetId } : {}),
    ...(input.config !== undefined ? { config: input.config as Prisma.InputJsonValue } : {}),
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
  };
  // One write: the move and the other fields of this patch land in one
  // transaction (F-409), so a failing field cannot leave the item moved.
  const updated = toMenuItemNode(
    moveTo
      ? await moveMenuItem(itemId, menuId, moveTo.parentId, data)
      : await updateMenuItem(itemId, data),
  );
  await bustMenu(menu.slug);
  return updated;
}

export async function deleteItemForAdmin(menuId: string, itemId: string): Promise<void> {
  const menu = await loadMenu(menuId);
  const item = await findMenuItemById(itemId);
  if (!item || item.menuId !== menuId)
    throw new NotFoundError({ messageKey: "menu.menu_item_not_found" });
  await deleteMenuItem(itemId); // cascades the subtree
  await bustMenu(menu.slug);
}

/**
 * Persist a new sibling order under one parent (null = roots). Every id must be
 * an existing sibling under that parent in this menu, else the whole call is
 * rejected (400) before any write — the reorder is atomic. Returns the menu
 * with its freshly-assembled tree.
 */
export async function reorderItemsForAdmin(
  menuId: string,
  parentId: string | null,
  orderedItemIds: string[],
): Promise<MenuDetail> {
  const menu = await loadMenu(menuId);
  // Moved into `reorderItems`, in the transaction that renumbers (#975) — see
  // the note on `reorderTerms` for why membership alone is not the check.
  await reorderItems(menuId, parentId, orderedItemIds);
  await bustMenu(menu.slug);
  return toMenuDetail(menu, await listItems(menuId));
}
