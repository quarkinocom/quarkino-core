import type { MenuLinkType } from "../../generated/prisma/enums.js";
import { BadRequestError, ValidationError } from "../../utils/app-error.js";
import {
  RedirectTargetError,
  navigableTarget,
  type RedirectTargetRefusal,
  type RedirectTargetVerdict,
} from "../seo/redirect-target.js";

/**
 * Tree-integrity + shape guards for menu items. The DB stores a plain adjacency
 * list; all structural rules (depth, cycles, link/icon shape) live here so the
 * schema stays simple. Depth is capped so payloads and the admin UI stay bounded.
 */
export const MAX_MENU_DEPTH = 3; // top → mega column → leaf

/** A minimal shape sufficient for the tree math (id + parentId). */
export interface ItemNodeRef {
  id: string;
  parentId: string | null;
}

/** 1-based level of an item (a root is level 1). Tolerates a broken chain. */
export function itemLevel(items: ItemNodeRef[], itemId: string): number {
  const byId = new Map(items.map((i) => [i.id, i]));
  let level = 1;
  let current = byId.get(itemId);
  const seen = new Set<string>();
  while (current?.parentId && !seen.has(current.id)) {
    seen.add(current.id);
    current = byId.get(current.parentId);
    if (!current) break;
    level += 1;
  }
  return level;
}

/** Height of the subtree rooted at `itemId` (0 for a leaf). */
export function subtreeHeight(items: ItemNodeRef[], itemId: string): number {
  const childrenOf = new Map<string, string[]>();
  for (const i of items) {
    if (!i.parentId) continue;
    (childrenOf.get(i.parentId) ?? childrenOf.set(i.parentId, []).get(i.parentId)!).push(i.id);
  }
  const walk = (id: string, depth: number): number => {
    const kids = childrenOf.get(id) ?? [];
    if (kids.length === 0) return depth;
    return Math.max(...kids.map((k) => walk(k, depth + 1)));
  };
  return walk(itemId, 0);
}

/** Whether `candidateId` lies within the subtree rooted at `ancestorId`. */
export function isDescendant(
  items: ItemNodeRef[],
  candidateId: string,
  ancestorId: string,
): boolean {
  const byId = new Map(items.map((i) => [i.id, i]));
  let current = byId.get(candidateId);
  const seen = new Set<string>();
  while (current?.parentId && !seen.has(current.id)) {
    if (current.parentId === ancestorId) return true;
    seen.add(current.id);
    current = byId.get(current.parentId);
  }
  return false;
}

/**
 * Why an href was refused, as a message key — one per rule `navigableTarget`
 * enforces, in this surface's own words.
 *
 * Mapped rather than reused: the redirect catalogue says "destination" and
 * talks about an allowed-sites list a menu item does not have. The RULE is
 * shared; the sentence an operator reads is about the thing in front of them.
 */
const HREF_REFUSAL: Readonly<Record<RedirectTargetRefusal, string>> = {
  "redirect.target_empty": "menu.href_empty",
  "redirect.target_too_long": "menu.href_too_long",
  "redirect.target_malformed": "menu.href_malformed",
  "redirect.target_not_a_path": "menu.href_not_a_path",
  "redirect.target_scheme_not_allowed": "menu.href_scheme_not_allowed",
  "redirect.target_has_userinfo": "menu.href_has_userinfo",
  // Unreachable from here — a menu item passes `null` for the allow-list, so
  // the host question is never asked. Mapped anyway, because a map with a hole
  // in it fails at the one input nobody predicted, and the type is what would
  // have to change for this to become reachable.
  "redirect.target_host_not_allowed": "menu.href_malformed",
};

/**
 * What an href must be, for a link type — presence AND destination (#939).
 *
 * 🔴 This used to ask only whether an href was PRESENT. So
 * `javascript:alert(document.cookie)` was stored on an `INTERNAL` item and
 * served verbatim by the public, unauthenticated `GET /menus/{slug}` — and the
 * contract hands `href`, `target` and `rel` over as separate fields to put on
 * an anchor, so the ordinary front end renders it and a visitor gets script
 * execution in the site's own origin from the site's own navigation bar.
 *
 * The check is `navigableTarget`, not a new predicate: the same question is
 * already answered for redirects and short links against an evasion corpus
 * written before the code. A fourth implementation would be a fourth chance to
 * get `//evil.example`, `/\evil.example` and `ht\ttps://…` wrong.
 *
 * The link TYPE decides which verdict is acceptable, which is the part no
 * shared validator can know: an `INTERNAL` item must resolve against our own
 * origin, an `EXTERNAL` one must be an absolute address. Storing an absolute
 * foreign URL under `INTERNAL` is not a security hole, but it is a lie the
 * panel renders and the sitemap believes.
 */
export function resolveLinkHref(
  linkType: MenuLinkType,
  href: string | null | undefined,
): string | null {
  const hasHref = typeof href === "string" && href.trim().length > 0;
  if (linkType === "NONE" && hasHref) {
    // 🔴 A `ValidationError` (422 + `details.fields`), not the `BadRequestError`
    // this used to be. Every refusal on this endpoint is now one envelope: the
    // panel renders inline field errors from `details.fields`, and an endpoint
    // that answers a bad field two ways makes that contract unusable for half
    // its own refusals — which is #833's complaint, decided in §6.4 and applied
    // here first because this surface was being changed anyway.
    throw new ValidationError(
      { href: "menu.a_none_heading_item_must_not" },
      { messageKey: "menu.a_none_heading_item_must_not" },
    );
  }
  if (linkType !== "INTERNAL" && linkType !== "EXTERNAL") return href ?? null;
  if (!hasHref) {
    throw new ValidationError(
      { href: "menu.link_requires_href" },
      {
        messageKey: "menu.link_requires_href",
        params: { linkType },
        terms: { linkType: `menu.link_type.${linkType}` },
      },
    );
  }

  const verdict = readHref(href);
  if (linkType === "INTERNAL" && verdict.kind !== "internal") {
    throw new ValidationError(
      { href: "menu.href_must_be_internal" },
      { messageKey: "menu.href_must_be_internal" },
    );
  }
  if (linkType === "EXTERNAL" && verdict.kind !== "external") {
    throw new ValidationError(
      { href: "menu.href_must_be_external" },
      { messageKey: "menu.href_must_be_external" },
    );
  }
  return verdict.target;
}

/**
 * The stored form of an href, or a refusal naming the field.
 *
 * `null` for the allow-list: a menu item is a visible anchor a visitor reads
 * before clicking, and linking out is the feature. Every other rule still runs
 * — see the two-questions note in `redirect-target.ts`.
 */
function readHref(href: string): RedirectTargetVerdict {
  try {
    return navigableTarget(href, null);
  } catch (error) {
    if (error instanceof RedirectTargetError) {
      const key = HREF_REFUSAL[error.reason];
      throw new ValidationError({ href: key }, { messageKey: key });
    }
    throw error;
  }
}

/**
 * Whether a STORED href would be accepted today — for the admin read to report
 * on rows written before #939, without taking a live site's menu away.
 *
 * The wave-6 precedent (`currencyQuotable`, `formResolved`): publish the
 * disagreement where an operator already looks, beside the field it is about.
 * Refusing to serve the item would remove navigation from a site whose operator
 * may not have written the row; refusing an unrelated edit punishes whoever
 * opens it next.
 */
export function hrefIsNavigable(linkType: MenuLinkType, href: string | null | undefined): boolean {
  try {
    // A stored row is navigable only if it is BOTH accepted and already in the
    // form the write would have stored — otherwise a row holding
    // `ht\ttps://…` would report as fine while being a different string from
    // the one the validator approved.
    return resolveLinkHref(linkType, href) === (href ?? null);
  } catch {
    return false;
  }
}

/** At most one icon source — an icon-package slug OR an uploaded asset. */
export function assertIconChoice(
  iconSlug: string | null | undefined,
  iconAssetId: string | null | undefined,
): void {
  if (iconSlug && iconAssetId) {
    // Named on BOTH fields: the operator supplied two and the panel cannot know
    // which one they meant to drop, so marking either alone would be a guess.
    throw new ValidationError(
      {
        iconSlug: "menu.provide_either_iconslug_or_iconassetid_not",
        iconAssetId: "menu.provide_either_iconslug_or_iconassetid_not",
      },
      { messageKey: "menu.provide_either_iconslug_or_iconassetid_not" },
    );
  }
}

/**
 * Validate placing a subtree of the given height under `parentId` (or at root
 * when null): the parent must belong to this menu and the deepest resulting
 * descendant must stay within MAX_MENU_DEPTH.
 */
export function assertPlacement(
  items: ItemNodeRef[],
  parentId: string | null,
  height: number,
): void {
  let newLevel = 1;
  if (parentId) {
    const parent = items.find((i) => i.id === parentId);
    if (!parent) throw new BadRequestError({ messageKey: "menu.parent_item_does_not_belong_to" });
    newLevel = itemLevel(items, parentId) + 1;
  }
  if (newLevel + height > MAX_MENU_DEPTH) {
    throw new BadRequestError({
      messageKey: "menu.too_deep",
      params: { max: MAX_MENU_DEPTH },
    });
  }
}
