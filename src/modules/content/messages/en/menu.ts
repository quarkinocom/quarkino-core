/** English catalog — menus (M27 T27.9 batch D). */
export const enMenu: Readonly<Record<string, string>> = {
  "menu.menu_not_found": "Menu not found.",
  "menu.too_many_slugs": "Too many menus in one request (max {max}).",
  "menu.iconassetid_does_not_reference_a_known": "iconAssetId does not reference a known asset.",
  "menu.menu_item_not_found": "Menu item not found.",
  "menu.an_item_cannot_be_its_own": "An item cannot be its own parent.",
  "menu.cannot_move_an_item_under_its": "Cannot move an item under its own descendant.",
  "menu.all_ids_must_be_existing_siblings":
    "A new order must list every item under this parent, each exactly once. A partial order would " +
    "renumber some and leave the rest where they were.",
  "menu.a_menu_with_that_slug_already": "A menu with that slug already exists.",
  "menu.a_none_heading_item_must_not": "A NONE (heading) item must not have an href.",
  "menu.provide_either_iconslug_or_iconassetid_not":
    "Provide either iconSlug or iconAssetId, not both.",
  "menu.parent_item_does_not_belong_to": "Parent item does not belong to this menu.",
  "menu.link_requires_href": "A {linkType} item requires an href.",
  "menu.href_empty": "Enter where this item should link to.",
  "menu.href_too_long": "That link is too long.",
  "menu.href_malformed": "That is not a path or a web address.",
  "menu.href_not_a_path":
    "A link starting with two slashes points at another site. Use a single leading slash for a page on this site, or the full address for an external one.",
  "menu.href_scheme_not_allowed":
    "A menu link must be an http or https address, or a path on this site.",
  "menu.href_has_userinfo": "A link cannot carry a username or password before the site name.",
  "menu.href_must_be_internal":
    "An INTERNAL item links to a path on this site, starting with a single slash.",
  "menu.href_must_be_external":
    "An EXTERNAL item links to a full web address, starting with http:// or https://.",
  "menu.too_deep": "Menu items may not nest deeper than {max} levels.",
};
