import type { Menu, MenuItem } from "../../generated/prisma/client.js";
import type { MenuLayout, MenuLinkType } from "../../generated/prisma/enums.js";
import { toPictureDto, type PictureDto, type PicturedAsset } from "../media/media-view.js";
import { hrefIsNavigable } from "../../services/menu/menu-item-validation.js";

/** A menu without its items — used for list responses. */
export interface MenuSummary {
  id: string;
  slug: string;
  name: string;
  location: string | null;
  layout: MenuLayout;
  locale: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One assembled tree node (admin shape — raw icon fields, no resolution). */
export interface MenuItemNode {
  id: string;
  label: string;
  linkType: MenuLinkType;
  href: string | null;
  /** False when this stored href would be refused by today's write (#939). */
  hrefNavigable: boolean;
  target: string | null;
  rel: string | null;
  iconSlug: string | null;
  iconAssetId: string | null;
  config: unknown;
  isActive: boolean;
  sortOrder: number;
  children: MenuItemNode[];
}

export interface MenuDetail extends MenuSummary {
  items: MenuItemNode[];
}

export function toMenuSummary(menu: Menu): MenuSummary {
  return {
    id: menu.id,
    slug: menu.slug,
    name: menu.name,
    location: menu.location,
    layout: menu.layout,
    locale: menu.locale,
    isActive: menu.isActive,
    createdAt: menu.createdAt.toISOString(),
    updatedAt: menu.updatedAt.toISOString(),
  };
}

/** Map one item row to a childless tree node (children filled by the assembler). */
export function toMenuItemNode(item: MenuItem): MenuItemNode {
  return {
    id: item.id,
    label: item.label,
    linkType: item.linkType,
    href: item.href,
    // #939's other half — the rows already stored. The operator sees WHICH
    // items carry an href the write would now refuse, beside the field it is
    // about, rather than discovering it when a visitor does.
    hrefNavigable: hrefIsNavigable(item.linkType, item.href),
    target: item.target,
    rel: item.rel,
    iconSlug: item.iconSlug,
    iconAssetId: item.iconAssetId,
    config: item.config,
    isActive: item.isActive,
    sortOrder: item.sortOrder,
    children: [],
  };
}

/**
 * Assemble a flat item list into an ordered tree (adjacency list → nested).
 * `activeOnly` drops disabled items *and their whole subtree* (a disabled
 * parent hides its children), which the public read relies on. Input is assumed
 * ordered by (parentId, sortOrder); output preserves sortOrder per level.
 */
export function buildItemTree(items: MenuItem[], activeOnly = false): MenuItemNode[] {
  const visible = activeOnly ? items.filter((i) => i.isActive) : items;
  const nodes = new Map<string, MenuItemNode>();
  for (const item of visible) nodes.set(item.id, toMenuItemNode(item));

  const roots: MenuItemNode[] = [];
  for (const item of visible) {
    const node = nodes.get(item.id);
    if (!node) continue;
    // A child whose parent was filtered out (inactive, or belongs elsewhere)
    // is promoted to nothing — it's hidden along with its ancestor.
    const parent = item.parentId ? nodes.get(item.parentId) : undefined;
    if (item.parentId && !parent) continue;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const sortRec = (list: MenuItemNode[]) => {
    list.sort((a, b) => a.sortOrder - b.sortOrder);
    for (const n of list) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

export function toMenuDetail(menu: Menu, items: MenuItem[]): MenuDetail {
  return { ...toMenuSummary(menu), items: buildItemTree(items) };
}

// --- public read (frontend contract) --------------------------------------

/** An icon-package slug, or an uploaded picture in every size it has. */
export interface PublicMenuIcon extends Partial<PictureDto> {
  slug?: string;
}

export interface PublicMenuItem {
  label: string;
  linkType: MenuLinkType;
  href: string | null;
  target: string | null;
  rel: string | null;
  icon: PublicMenuIcon | null;
  config: unknown;
  children: PublicMenuItem[];
}

export interface PublicMenu {
  slug: string;
  name: string;
  location: string | null;
  layout: MenuLayout;
  locale: string | null;
  items: PublicMenuItem[];
}

/**
 * Resolve an item's icon to the frontend contract: an uploaded asset becomes a
 * proxied `/media` URL; otherwise the icon-package slug passes through; neither
 * → null.
 */
function resolveIcon(
  node: MenuItemNode,
  baseUrl: string,
  /** The assets the icons name, by id. */
  pictures: ReadonlyMap<string, PicturedAsset>,
  rendered?: (assetId: string) => void,
): PublicMenuIcon | null {
  const picture = pictures.get(node.iconAssetId ?? "");
  if (picture) {
    // Recorded where it is read (#1319): the menu cache files the menu under
    // this asset, so deleting the asset reaches the menu that showed it.
    rendered?.(picture.id);
    return toPictureDto(picture, baseUrl);
  }
  if (node.iconSlug) return { slug: node.iconSlug };
  return null;
}

function toPublicNode(
  node: MenuItemNode,
  baseUrl: string,
  /** The assets the icons name, by id. */
  pictures: ReadonlyMap<string, PicturedAsset>,
  rendered?: (assetId: string) => void,
): PublicMenuItem {
  return {
    label: node.label,
    linkType: node.linkType,
    // 🔴 An href stored before #939 may be `javascript:` or `data:`, and this
    // is the unauthenticated read that hands it to a browser. It is dropped
    // rather than served, and the ITEM is kept: the label still renders, the
    // tree keeps its shape, and the executable payload is gone the moment this
    // ships — without waiting for an operator to open a menu they may not know
    // is affected.
    //
    // Not the wave-6 "report, do not refuse" precedent, and the difference is
    // the point: an unquotable shipping rate is an operational disagreement,
    // and this is script execution in the site's own origin. Reporting belongs
    // on the ADMIN read (`hrefNavigable`), where somebody can act on it.
    href: hrefIsNavigable(node.linkType, node.href) ? node.href : null,
    target: node.target,
    rel: node.rel,
    icon: resolveIcon(node, baseUrl, pictures, rendered),
    config: node.config,
    children: node.children.map((child) => toPublicNode(child, baseUrl, pictures, rendered)),
  };
}

/**
 * The public menu object: active items only, icons resolved, ordered.
 * `rendered` is told each asset an icon resolved to, as it is resolved.
 */
export function toPublicMenu(
  menu: Menu,
  items: MenuItem[],
  baseUrl: string,
  /** The assets the icons name, by id. */
  pictures: ReadonlyMap<string, PicturedAsset>,
  rendered?: (assetId: string) => void,
): PublicMenu {
  return {
    slug: menu.slug,
    name: menu.name,
    location: menu.location,
    layout: menu.layout,
    locale: menu.locale,
    items: buildItemTree(items, true).map((node) =>
      toPublicNode(node, baseUrl, pictures, rendered),
    ),
  };
}
