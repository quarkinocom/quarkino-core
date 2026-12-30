/**
 * English catalog — links, redirects and short links (M47, M65).
 *
 * One domain file for the whole milestone rather than four, which is what the
 * parallel-milestone protocol asks for: two sessions each adding a whole file
 * cannot conflict, and two sessions editing one shared file always can. The key
 * PREFIXES still follow the noun they belong to (`links.`, `redirect.`,
 * `short_link.`, `seo.`, `link_check.`) — the file is the milestone's, the keys
 * are the domain's.
 *
 * Abuse control (`ip_block.`) and the outbound boundary (`outbound.`) are the
 * kernel's, in `src/i18n/messages/en/{ip-block,outbound}.ts` (M72 T72.6).
 */
export const enLinks: Readonly<Record<string, string>> = {
  // --- the not-found collector (T47.1a) ------------------------------------
  "links.not_found_path_missing": "That collected URL does not exist.",

  // --- redirects (T47.1b) ---------------------------------------------------
  //
  // Each target refusal names the RULE that was broken rather than saying
  // "invalid". An operator who pasted a protocol-relative URL by accident can
  // fix that; an operator told "invalid" opens a support ticket.
  "redirect.not_found": "That redirect does not exist.",
  "redirect.source_exists": "A redirect from that path already exists.",
  "redirect.source_not_a_path":
    "The source must be a path on this site, such as \u201c/old-page\u201d.",
  "redirect.status_code_not_allowed": "A redirect must be 301 (permanent) or 302 (temporary).",
  "redirect.would_loop": "A redirect cannot point at its own source.",
  "redirect.target_empty": "Enter where this path should go.",
  "redirect.target_too_long": "That destination is too long.",
  "redirect.target_malformed": "That is not a path or a web address.",
  "redirect.target_not_a_path":
    "A destination starting with two slashes points at another site. Use a single leading slash for a page on this site, or the full address of an allowed site.",
  "redirect.target_scheme_not_allowed": "A destination must be an http or https address.",
  "redirect.target_has_userinfo":
    "A destination cannot carry a username or password before the site name.",
  "redirect.target_host_not_allowed":
    "That site is not on the allowed list. Add it in Settings first, or use a path on this site.",

  // --- pattern rules (M65 T65.1) -------------------------------------------
  //
  // Every one of these names the supported form rather than saying "invalid
  // pattern". An operator who typed a regular expression needs to be told what
  // this field actually accepts, in the same message that refuses them —
  // otherwise the next thing they try is another regular expression.
  "redirect.pattern_no_wildcard":
    "A pattern rule needs one \u201c*\u201d, as in \u201c/old-section/*\u201d. Without it, use an exact redirect.",
  "redirect.pattern_many_wildcards":
    "A pattern may use \u201c*\u201d once. One rule matches one moved section.",
  "redirect.pattern_metacharacter":
    "A pattern is a path with one \u201c*\u201d in it \u2014 not a regular expression. Remove the other symbols.",
  "redirect.pattern_capture_reference":
    "Write \u201c*\u201d in the destination where the matched part should go, not \u201c$1\u201d.",
  "redirect.pattern_target_wildcard_unmatched":
    "The destination may use \u201c*\u201d once, to place the part the pattern matched.",
  "redirect.pattern_wildcard_in_host":
    "In a destination on another site, \u201c*\u201d may only appear after the site name \u2014 otherwise the matched part would choose the site.",
  "redirect.pattern_self_match":
    "This rule matches what it produces, so it would redirect forever. Send the matched paths somewhere the pattern does not cover.",
  "redirect.pattern_limit_reached":
    "There are already as many pattern rules as this site allows. Retire one first \u2014 every rule is checked on every unmatched request.",
  "redirect.exact_source_has_wildcard":
    "An exact redirect matches one path. To move a whole section, set the rule type to pattern.",

  // --- the canonical answer (M65 T65.2) -------------------------------------
  "seo.canonical.one_address_required":
    "Ask about one thing: either a path, or a content type with the slug or the key of one entry.",
  "seo.canonical.not_a_path":
    "That is not a path on this site. Use a root-relative path such as \u201c/old-page\u201d.",

  // --- short links (T47.2a) -------------------------------------------------
  "short_link.not_found": "That short link does not exist.",
  "short_link.key_exists": "That short code is already in use.",
  "short_link.key_reserved": "That short code is reserved by the site.",
  "short_link.key_length": "A short code must be between 3 and 64 characters.",
  "short_link.key_charset": "A short code may use only lowercase letters, digits and hyphens.",
  "short_link.key_too_short_for_private_target":
    "This link's code is too short to point at a page that is not published — it was made for one that is. Make a new link for that page instead.",
  "short_link.key_manual_private_target":
    "A short code can only be chosen by hand for a page that is already published. Links to unpublished content get a long, unguessable code so the list of what is coming cannot be walked.",
  "short_link.key_generation_failed": "Could not allocate a short code. Please try again.",
  "short_link.target_required": "Choose what this short link points at.",
  "short_link.target_ambiguous":
    "Send one target or say which kind you mean — an entry and a URL together is two answers.",
  "short_link.target_entry_missing": "That content does not exist.",
  "short_link.expiry_in_past": "The end of a short link has to be in the future.",
  "short_link.bad_expiry": "That is not a valid expiry date.",
  // 🔒 Printed material outlives the link (M65 T65.4). Each refusal names WHICH
  // state it is, because the two need different decisions: a paused campaign is
  // reprinted, an expired one usually is not.
  "short_link.qr_disabled":
    "This short link is switched off, so a code for it would point at a page that does not " +
    "answer. Turn it back on, or ask again with \u201cinclude inactive\u201d if you are " +
    "reprinting something that already carries this code.",
  "short_link.qr_expired":
    "This short link has expired, so a code for it would point at a page that does not answer. " +
    "Extend the expiry, or ask again with \u201cinclude inactive\u201d if you are reprinting " +
    "something that already carries this code.",
  "redirect.address_rule_follows_its_pattern":
    "This rule covers every old address of a content type or a vocabulary, and follows its path pattern. It can be switched off, annotated or deleted, and its status chosen, but not its addresses.",
  "redirect.path_taken_by_rule":
    "A redirect written by hand already starts at {path}, so the page cannot move there. " +
    "Delete or change that redirect first.",
  "link_check.not_found": "That link check does not exist.",
  "link_check.coverage":
    "Entry bodies only. Menus, layout blocks, taxonomy descriptions and settings are not checked. " +
    "Links to this instance's configured storefront address are reported as internal and not " +
    "fetched; an instance serving more than one storefront sees only the configured one as its own.",
  "link_check.stalled":
    "The check stopped before it finished (its worker went away) and was closed by the sweep.",
};
