# Redirects

An address that was printed, linked or indexed must go on leading somewhere after the page has moved. An
editor writes the rule by hand, for one address or for a whole family of them; the system writes it by
itself when a published page changes its address. Addresses that nobody has a rule for yet are told in
[broken addresses](broken-addresses.md).

## Who, and what must be true first

- **Writing, changing, removing or importing a rule is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Editor** with `links.list`, `links.view`, `links.create`, `links.edit`, `links.destroy` (content
  management holds all; the writing level lacks destroy).
- **Visitor** who asks for an address that no route of the API answers.
- **The system**, when a page moves.
- Settings: the storefront's address; `redirect_allowed_hosts`, a list of outside hosts split by comma or
  line, where `.example.org` allows its subdomains. It is offered by the settings screen and empty by
  default, so out of the box only the site's own host is allowed.
- Rules belong to the instance.

## The map

```mermaid
flowchart TD
  ask["Visitor asks for /old"] --> known{"A route answers?"}
  known -->|"yes"| page["The answer, no redirect looked at"]
  known -->|"no"| exact{"An exact rule?"}
  exact -->|"enabled"| walk["Follow, at most 5 hops"]
  exact -->|"none, or disabled"| pat{"A pattern, in sort order?"}
  pat -->|"yes"| walk
  pat -->|"no"| addr{"An address a type or a vocabulary had?"}
  addr -->|"its page is found"| walk
  addr -->|"no"| nothing["404"]
  walk -->|"target is safe"| go["301 or 302 to the last target"]
  walk -->|"ring, or too long, or unsafe"| nothing
  nothing --> list["Counted among the broken addresses"]
  go --> count["Hit counted, also on a cached answer; written in batches"]
```

## Journeys

### J1. Look at the rules

**Where they are.** Content, Links, Redirects.

1. The list → `GET /admin/links/redirects` with `enabled`, `provenance` (`MANUAL`, `AUTOMATIC`),
   `matchKind` (`exact`, `pattern`, `address`), `search`, a sort on path, hits, order or dates, newest first → a page of at most 100.
2. Open one → `GET /admin/links/redirects/{id}` → the rule, its hits, and who made it. An automatic one
   has nobody.

**Result.** The editor knows what is in force.

**If, and else.**

| What is different       | The answer               | What the person sees                                             | What they can do       |
| ----------------------- | ------------------------ | ---------------------------------------------------------------- | ---------------------- |
| None yet                | 200, empty               | "Rules appear here by themselves when a page moves"              | Make one               |
| Search holds `%` or `_` | 200                      | More than expected: they act as wildcards                        | Filter further         |
| Search in capitals      | 200                      | Found: stored paths are lower case                               |                        |
| Gone meanwhile          | 404 `redirect.not_found` | Back to the list                                                 |                        |
| A busy address          | 200                      | Every answer counted, cached ones too, each rule of a chain once | Hits arrive in batches |

**What else changes.** Nothing. **Order and time.** Hits are buffered in the process and written in
batches, so the number is a little late [src/services/seo/redirect-resolver.ts `countHit`].
**Can it be taken back.** Reading only.

### J2. Send one old address to a new one

1. "New rule": from `/Old-Page/?x=1` to `/new-page`, 301 → `POST /admin/links/redirects`
   `{sourcePath, target, statusCode?, enabled?, note?}` → 201. The path comes back cleaned: `/old-page`.
   Query, fragment, trailing slash, double slashes and capitals are dropped [src/services/seo/redirect.service.ts].
2. The screen shows the cleaned path, so the person is not surprised by it later.

**Result.** From the next request the old address leads to the new one, the query string **not** carried.

**If, and else.**

| What is different                     | The answer                                                                                               | What the person sees                                                         | What they can do                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| A full address as the source          | 422 `redirect.source_not_a_path`                                                                         | The source field                                                             | Only the path                                                                                                   |
| A `*` in an exact rule                | 422 `redirect.exact_source_has_wildcard`                                                                 | The source field                                                             | Choose "pattern" (J3)                                                                                           |
| The target is empty, too long, broken | 422 `redirect.target_empty`, `_too_long`, `_malformed`, `_not_a_path`                                    | The target field                                                             |                                                                                                                 |
| `javascript:` or a name in the host   | 422 `redirect.target_scheme_not_allowed`, `redirect.target_has_userinfo`                                 | The target field                                                             |                                                                                                                 |
| An outside host not on the list       | 422 `redirect.target_host_not_allowed`                                                                   | "This site is not allowed"                                                   | Ask the operator of the instance to add it to `redirect_allowed_hosts` ([settings](../04-instance/settings.md)) |
| 307, 308                              | 400 `REQUEST_VALIDATION` (the import, which has no such schema, says `redirect.status_code_not_allowed`) | The choice has two values                                                    |                                                                                                                 |
| There is a rule for it                | 409 `redirect.source_exists`                                                                             | "Already leads to …"                                                         | Open that rule; it may be disabled or automatic                                                                 |
| It would lead back                    | 409 `redirect.would_loop`                                                                                | The target field                                                             | Delete or change the rule in the way                                                                            |
| The target is itself redirected       | 201                                                                                                      | Two steps become one for the visitor, up to three                            | Point it at the end                                                                                             |
| A page lives at the source            | 201                                                                                                      | On an API route: never used. On a storefront page: depends on the storefront | Say so on screen                                                                                                |
| Second click, retry                   | 409 for the second                                                                                       | Already there                                                                | Reload                                                                                                          |
| A Persian path                        | 201                                                                                                      | Stored as letters, matched when asked in encoded form                        | The outgoing header is encoded                                                                                  |

**What else changes.** Audit `create`; the whole redirect cache is dropped. If the cache store does not
answer, that failure is swallowed and an old "nothing here" may live a minute, an old target an hour.

**Order and time.** Two editors, one source: the unique index chooses. The loop check is not locked: two
rules made at once, A to B and B to A, could both pass; the walk then answers 404 and logs an error
(_unverified_ by a run).

**Can it be taken back.** Disable or delete. A browser that has seen a 301 may remember it for ever: use
302 for what is temporary.

### J3. Move a whole section with a pattern

1. From `/blog/*` to `/news/*`, kind "pattern", an order → `POST /admin/links/redirects`
   `{matchKind: "pattern", sourcePath, target, sortOrder}` → 201.
2. Several patterns: the lowest `sortOrder` is tried first, then the oldest.

**If, and else.**

| What is different                       | The answer                                                                 | What the person sees                                         | What they can do                                 |
| --------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| No `*`, or two                          | 422 `redirect.pattern_no_wildcard`, `redirect.pattern_many_wildcards`      | The source field                                             | Exactly one                                      |
| Regular-expression signs, `$1`          | 422 `redirect.pattern_metacharacter`, `redirect.pattern_capture_reference` | Not a regular expression                                     | Use `*`                                          |
| `*` in the target without one in source | 422 `redirect.pattern_target_wildcard_unmatched`                           | The target field                                             |                                                  |
| `*` in the host of the target           | 422 `redirect.pattern_wildcard_in_host`                                    | The target field                                             | A fixed host                                     |
| A hundred patterns exist                | 422 `redirect.pattern_limit_reached`                                       | "Full"                                                       | Delete one, also a disabled one (they count too) |
| The target falls under the pattern      | 409 `redirect.pattern_self_match`                                          | It would catch itself                                        | Another target                                   |
| A disabled exact rule for one address   | 201                                                                        | The pattern answers it: a disabled rule is treated as absent |                                                  |

**Result, side effects, time and undo** as in J2.

### J4. Change, pause or remove a rule

1. `PATCH /admin/links/redirects/{id}` with a new target, kind, order, note, or `enabled: false` → 200.
   Every check of J2 and J3 runs again over the whole rule.
2. Or `DELETE /admin/links/redirects/{id}` → 204.

**If, and else.**

| What is different                                                 | The answer                             | What the person sees               | What they can do      |
| ----------------------------------------------------------------- | -------------------------------------- | ---------------------------------- | --------------------- |
| An outside host was taken off the list, and only the note changes | 422 `redirect.target_host_not_allowed` | An error on a field not touched    | Delete the rule       |
| Gone                                                              | 404 `redirect.not_found`               | Reload                             |                       |
| Nothing changed                                                   | 400, field `_`                         |                                    |                       |
| Deleting an automatic rule                                        | 204                                    | The old address is broken from now | Type it again by hand |
| Writer without destroy                                            | 403                                    | No delete                          | Pause it              |

**What else changes.** Audit; the row of a deletion keeps source, target and hits, enough to type it again.
**Order and time.** Last writer wins. **Can it be taken back.** Pausing yes; deletion only by hand, the hits
are lost.

### J5. A page changes its address

**Where they are.** The editor saves a published page with a new slug or canonical path, or moves it in
the [page tree](../06-editorial/page-tree.md).

1. In the same transaction the system refuses the move when an enabled rule typed by hand has the **new**
   address as its source; else it deletes the automatic rules whose source is the new address, points
   rules that led to the old address at the new one, and writes a 301 from old to new, marked automatic
   [src/services/seo/entry-redirect.service.ts `recordPathMoves`].
2. Nothing is shown. The list of rules has a new row.

**Result.** Old links work, with one step.

**If, and else.**

| What is different                                     | The answer                                                              | What is true afterwards                                                       |
| ----------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| The page was a draft                                  | no rule                                                                 | Nobody knew the address                                                       |
| An enabled rule for the old address exists            | it stays: the person's target wins                                      | The old address leads where that rule says                                    |
| A disabled automatic rule for the old address         | re-pointed at the new address and switched on                           | Old links work                                                                |
| A disabled rule typed by hand for the old address     | it stays disabled, and is treated as absent                             | The old address is redirected only if a pattern catches it                    |
| An enabled rule typed by hand sits on the new address | 409 `redirect.path_taken_by_rule`, with the path; the page is not saved | The editor decides: change or delete the rule (J4), or choose another address |
| An automatic rule sits on the new address             | it is deleted                                                           | Only a log line says so                                                       |
| Renamed and renamed back                              | the first rule is deleted                                               | No ring                                                                       |
| The page is trashed or unpublished                    | no rule                                                                 | The address is broken; see [broken addresses](broken-addresses.md)            |

**Order and time.** Saved together with the page or not at all. **Can it be taken back.** Rename back.

### J5b. A whole type or vocabulary changes its address

**Where they are.** The operator changes the path pattern of a [content type](../05-content-model/content-types.md)
or a [vocabulary](../05-content-model/taxonomies.md), or the setting `term_path_pattern`. Switching a type's `hierarchy.composedUrls` on moves its addresses the same way.

1. The save carries `redirectOldAddresses`, on unless they untick it. In the same transaction the system writes
   **one** rule for the pattern that is left (#304): `/old/{type:product}` → `/shop/{type:product}`, kind
   `address`, marked automatic, with `appliesTo: {kind, key, id, name}` (`id` and `name` null once the type or vocabulary is deleted).
2. A visitor on `/old/ring` → the entry with that slug in that type is found, and the answer is a 301 to where it
   lives **today** [src/services/seo/address-rules.ts].

**Result.** Every old address answers, in one step however many patterns ago the link was made: the earlier rules
of the type are pointed at the new pattern by the same save.

**If, and else.**

| What is different                                                  | The answer                                                     | What is true afterwards                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| They untick it                                                     | saved, no rule for the pattern left                            | Those addresses are 404; the ones before them still follow                        |
| The type was at `/{slug}`                                          | one rule, `/{type:product}`                                    | Only slugs of that type are sent on; every other address of the site is as it was |
| They switch `hierarchy.composedUrls` off                           | saved, no rule, on purpose: `/parent/child` is not one pattern | The addresses made from the tree are 404                                          |
| Another page lives at the same address today                       | not redirected                                                 | The page that is there wins                                                       |
| The page was renamed too, before or after                          | 301 through the rename's own rule                              | The link still leads to it                                                        |
| Nobody published in the type, or the vocabulary has no active term | no rule                                                        | Nobody knew an address                                                            |
| The pattern is changed back                                        | the rule of the pattern now in force is deleted                | The other pattern's rule leads to it                                              |
| The type's URLs composed from its hierarchy until now              | no rule                                                        | One pattern cannot say `/hub/section/piece`: those addresses are broken           |
| The setting `term_path_pattern` changes                            | one rule per vocabulary without a pattern of its own           | There is no box beside a setting: delete the rules that are not wanted            |
| A rule typed by hand, exact or `*`, covers the address             | that rule                                                      | The person's rule wins                                                            |
| They edit the rule's addresses or its kind                         | 409 `redirect.address_rule_follows_its_pattern`                | Pause it, note it, choose 301 or 302, or delete it (J4)                           |

**Can it be taken back.** Change the pattern back, or delete the rule. A deleted rule comes back only with another
change of the pattern. **A page for members** is redirected like any other: its new address decides who reads it.

### J6. Bring two thousand rules from the old site

1. The import screen (`15-data-support`), kind "Redirects", with `links.edit`; a file of source, target and
   perhaps status, kind, order, note.
2. A row for a rule **typed by hand** with another target is refused
   (`transfer.import.redirect.manual_conflict`): a spreadsheet does not overrule a person. Rings,
   unknown kinds and unsafe targets are refused row by row. New rows are marked automatic
   [src/services/import/definitions/redirects.import.ts].

**Can it be taken back.** Rule by rule, or as the import allows.

### J7. The visitor comes by the old address

1. The storefront does not know `/old-page` and repeats the path at the API, or asks for the
   [canonical address](seo-and-sitemap.md) → 301 or 302 with the new place. Any method redirects, only
   GET and HEAD are counted as broken when there is no rule.

**If, and else.**

| What is different                     | The answer               | What the visitor sees                            |
| ------------------------------------- | ------------------------ | ------------------------------------------------ |
| A ring, or more than five steps       | 404, an error in the log | "Not found"; nobody but the log reader knows why |
| A pattern expands to something unsafe | 404                      | "Not found"                                      |
| The storefront does not ask           | its own 404              | "Not found", and the path is **not** collected   |
| `?utm_…` on the old address           | redirect without it      | The campaign is lost                             |

## Seen as a product

1. Works well: unsafe targets are refused when typed and again when used; a ring is refused when typed.
   Checked.
2. **Fixed (F-217):** the list of outside hosts, `redirect_allowed_hosts`, is declared among the settings (group `seo`, empty by default, src/services/settings/read-setting-specs.ts) and the settings screen offers it; no key has to be created by hand. The instance alone answers it, never a company.
3. **Fixed (F-414):** a cached answer carries the ids of the rules it passed through and counts each, into
   the same buffered counter as a fresh walk (`src/services/seo/redirect-resolver.ts` `resolveRedirect`).
4. **Fixed (F-415):** a move onto an address held by an enabled rule typed by hand is refused with 409
   `redirect.path_taken_by_rule`; only automatic rules at the new address are removed
   (`src/services/seo/entry-redirect.service.ts` `recordPathMoves`).
5. **Fixed (F-416):** a disabled rule is treated as absent when a path is resolved, so the patterns are
   tried; a disabled automatic rule at the old address is re-pointed and switched on by the move. A
   disabled rule typed by hand there is left as the person set it (`src/services/seo/redirect-resolver.ts`
   `walk`, `src/services/seo/entry-redirect.service.ts`).
6. Missing: "what happens to this address?", a try-it field that walks the rules and shows the steps.
7. Missing: a public lookup that answers "where to" without a redirect, for a storefront that renders on
   the server.
8. Missing: the offer of a redirect when a published page is trashed or unpublished.
9. Missing: bulk delete, and an age ("not used for a year").
10. To decide: 308 and 307; carrying the query string; rules per organisation.

## Operations told here

| Operation                            | Journey | Scenario document                                                                    |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `GET /admin/links/redirects`         | J1      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_redirects.md)       |
| `POST /admin/links/redirects`        | J2, J3  | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_redirects.md)      |
| `GET /admin/links/redirects/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_redirects_id.md)    |
| `PATCH /admin/links/redirects/{id}`  | J4      | [scenario](../../endpoints/scenarios/admin-links/PATCH_admin_links_redirects_id.md)  |
| `DELETE /admin/links/redirects/{id}` | J4      | [scenario](../../endpoints/scenarios/admin-links/DELETE_admin_links_redirects_id.md) |
