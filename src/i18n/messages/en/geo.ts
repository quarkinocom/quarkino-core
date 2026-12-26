/**
 * English catalog — places, and the tree they live in (M54).
 *
 * ## Every refusal names the RULE, and the three that overlap say which one fired
 *
 * A move can be refused for three different reasons with the same status code:
 * the new parent is inside the moved node's own subtree, the child's level is
 * not deeper than the parent's, or the depth bound was reached. An operator
 * told only "invalid parent" cannot tell those apart, and neither can a test —
 * which is how a guard gets deleted and its test stays green.
 */
export const enGeo: Readonly<Record<string, string>> = {
  // --- a level, as a refusal names it (#221) ----------------------------------
  "geo.level.CONTINENT": "continent",
  "geo.level.COUNTRY": "country",
  "geo.level.PROVINCE": "province",
  "geo.level.CITY": "city",
  "geo.level.TOWN": "town",
  "geo.level.NEIGHBOURHOOD": "neighbourhood",
  // --- the tree rules (T54.3) -----------------------------------------------
  "geo.level_not_deeper":
    "A {child} cannot sit inside a {parent}. A place must be at a deeper level than the one it is in — though it may skip a level, so a city directly inside a country is fine.",
  "geo.cycle": "A place cannot be moved inside itself or inside one of the places it contains.",
  "geo.too_deep": "Places can be nested up to {max} levels deep.",
  "geo.parent_not_found": "No such parent place.",
  // A sibling name is unique per (parent, level): two cities called Tabriz in
  // one province are one city with two rows, and every address written against
  // either of them is then ambiguous. Refused as a 409, not a 500 (#977's
  // census) — the collision is an ordinary mistake with an ordinary answer.
  "geo.sibling_name_taken":
    'A {level} called "{name}" is already in this place. Rename one of them, or put this one somewhere else.',
  "geo.not_found": "No such place.",
  // Refused rather than cascaded, deliberately: removing a province would
  // otherwise take every city in it and silently unlink every address there.
  "geo.has_children":
    "This place still contains other places. Move or remove those first — deleting it would take all of them with it.",
  "geo.country_code_required": "A country-level place must say which country it is.",
  "geo.country_code_not_allowed":
    "Only a country-level place carries a country code; the country is already known from where this place sits.",
  // --- administering the tree (T54.4) ---------------------------------------
  "geo.country_unknown": "No such country. Add the country first, then the place that is in it.",
  "geo.reorder_siblings":
    "A new order may list only places that sit in the same place, each exactly once. Reorder one " +
    "set at a time; the places you leave out keep their order after the ones you list.",
  "geo.named_by_shipping_zone":
    "A shipping zone covers this place: {zones}. Remove it from the zone first — deleting it would quietly stop the zone from serving it.",
  "geo.named_by_promotion":
    "These published promotions are limited to this place: {promotions}. Publish them without it first — removing the place would quietly stop every code behind them from working.",
  // --- the public tree and the address check (division packs) -------------
  "geo.search_scope_required":
    "Say where to search: a country (country=IR) or a place (within=<id>).",
  "geo.within_outside_country": "That place is not in the country you searched.",
  "geo.retired": "This place is no longer offered. Choose another one.",
  "geo.outside_country": "This place is not in the address's country.",
  "geo.too_shallow":
    "Choose a more precise place: this shop asks for the place inside this one as well.",
  "geo.division_required": "Choose the place of this address from the list.",
};
