# Redirects

An address that was printed, linked or indexed must go on leading somewhere after the page has moved. An
editor writes the rule by hand, for one address or for a whole family of them; the system writes it by
itself when a published page changes its address. Addresses that nobody has a rule for yet are told in
[broken addresses](broken-addresses.md).

## Who, and what must be true first

- **Editor** with `links.list`, `links.view`, `links.create`, `links.edit`, `links.destroy` (content
  management holds all; the writing level lacks destroy).
- **Visitor** who asks for an address that no route of the API answers.
- **The system**, when a page moves.
- Settings: the storefront's address; `redirect_allowed_hosts`, a list of outside hosts split by comma or
  line, where `.example.org` allows its subdomains. No such setting exists until somebody makes it (see
  below), so out of the box only the site's own host is allowed.
- Rules belong to the instance.

## The map

```mermaid
flowchart TD
  ask["Visitor asks for /old"] --> known{"A route answers?"}
  known -->|"yes"| page["The answer, no redirect looked at"]
  known -->|"no"| exact{"An exact rule?"}
  exact -->|"enabled"| walk["Follow, at most 3 hops"]
  exact -->|"disabled"| nothing["404, patterns are not tried"]
  exact -->|"none"| pat{"A pattern, in sort order?"}
  pat -->|"yes"| walk
  pat -->|"no"| nothing
  walk -->|"target is safe"| go["301 or 302 to the last target"]
  walk -->|"ring, or too long, or unsafe"| nothing
  nothing --> list["Counted among the broken addresses"]
  go --> count["Hit counted, written every 30 s"]
```

## Journeys

### J1. Look at the rules

**Where they are.** Content, Links, Redirects.

1. The list → `GET /admin/links/redirects` with `enabled`, `provenance` (`MANUAL`, `AUTOMATIC`),
   `matchKind`, `search`, a sort on path, hits, order or dates, newest first → a page of at most 100.
2. Open one → `GET /admin/links/redirects/{id}` → the rule, its hits, and who made it. An automatic one
   has nobody.

**Result.** The editor knows what is in force.

**If, and else.**

| What is different           | The answer               | What the person sees                                | What they can do             |
| --------------------------- | ------------------------ | --------------------------------------------------- | ---------------------------- |
| None yet                    | 200, empty               | "Rules appear here by themselves when a page moves" | Make one                     |
| Search holds `%` or `_`     | 200                      | More than expected: they act as wildcards           | Filter further               |
| Search in capitals          | 200                      | Found: stored paths are lower case                  |                              |
| Gone meanwhile              | 404 `redirect.not_found` | Back to the list                                    |                              |
| "Hits: 4" on a busy address | 200                      | Too small a number (see below)                      | Do not delete by this number |

**What else changes.** Nothing. **Order and time.** Hits arrive half a minute late at best.
**Can it be taken back.** Reading only.

### J2. Send one old address to a new one

1. "New rule": from `/Old-Page/?x=1` to `/new-page`, 301 → `POST /admin/links/redirects`
   `{sourcePath, target, statusCode?, enabled?, note?}` → 201. The path comes back cleaned: `/old-page`.
   Query, fragment, trailing slash, double slashes and capitals are dropped [src/services/seo/redirect.service.ts].
2. The screen shows the cleaned path, so the person is not surprised by it later.

**Result.** From the next request the old address leads to the new one, the query string **not** carried.

**If, and else.**

| What is different                     | The answer                                                                                               | What the person sees                                                         | What they can do                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| A full address as the source          | 422 `redirect.source_not_a_path`                                                                         | The source field                                                             | Only the path                                                        |
| A `*` in an exact rule                | 422 `redirect.exact_source_has_wildcard`                                                                 | The source field                                                             | Choose "pattern" (J3)                                                |
| The target is empty, too long, broken | 422 `redirect.target_empty`, `_too_long`, `_malformed`, `_not_a_path`                                    | The target field                                                             |                                                                      |
| `javascript:` or a name in the host   | 422 `redirect.target_scheme_not_allowed`, `redirect.target_has_userinfo`                                 | The target field                                                             |                                                                      |
| An outside host not on the list       | 422 `redirect.target_host_not_allowed`                                                                   | "This site is not allowed"                                                   | Ask the operator of the instance; no setting on screen: **dead end** |
| 307, 308                              | 400 `REQUEST_VALIDATION` (the import, which has no such schema, says `redirect.status_code_not_allowed`) | The choice has two values                                                    |                                                                      |
| There is a rule for it                | 409 `redirect.source_exists`                                                                             | "Already leads to …"                                                         | Open that rule; it may be disabled or automatic                      |
| It would lead back                    | 409 `redirect.would_loop`                                                                                | The target field                                                             | Delete or change the rule in the way                                 |
| The target is itself redirected       | 201                                                                                                      | Two steps become one for the visitor, up to three                            | Point it at the end                                                  |
| A page lives at the source            | 201                                                                                                      | On an API route: never used. On a storefront page: depends on the storefront | Say so on screen                                                     |
| Second click, retry                   | 409 for the second                                                                                       | Already there                                                                | Reload                                                               |
| A Persian path                        | 201                                                                                                      | Stored as letters, matched when asked in encoded form                        | The outgoing header is encoded                                       |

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

| What is different                       | The answer                                                                 | What the person sees       | What they can do                                 |
| --------------------------------------- | -------------------------------------------------------------------------- | -------------------------- | ------------------------------------------------ |
| No `*`, or two                          | 422 `redirect.pattern_no_wildcard`, `redirect.pattern_many_wildcards`      | The source field           | Exactly one                                      |
| Regular-expression signs, `$1`          | 422 `redirect.pattern_metacharacter`, `redirect.pattern_capture_reference` | Not a regular expression   | Use `*`                                          |
| `*` in the target without one in source | 422 `redirect.pattern_target_wildcard_unmatched`                           | The target field           |                                                  |
| `*` in the host of the target           | 422 `redirect.pattern_wildcard_in_host`                                    | The target field           | A fixed host                                     |
| A hundred patterns exist                | 422 `redirect.pattern_limit_reached`                                       | "Full"                     | Delete one, also a disabled one (they count too) |
| The target falls under the pattern      | 409 `redirect.pattern_self_match`                                          | It would catch itself      | Another target                                   |
| A disabled exact rule for one address   | 201                                                                        | That one address stays 404 | Delete the disabled rule                         |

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

1. In the same transaction the system deletes any rule whose source is the **new** address, points rules
   that led to the old address at the new one, and writes a 301 from old to new, marked automatic
   [src/services/seo/entry-redirect.service.ts].
2. Nothing is shown. The list of rules has a new row.

**Result.** Old links work, with one step.

**If, and else.**

| What is different                      | The answer                   | What is true afterwards                                            |
| -------------------------------------- | ---------------------------- | ------------------------------------------------------------------ |
| The page was a draft                   | no rule                      | Nobody knew the address                                            |
| A rule for the old address exists      | it stays, even when disabled | The old address may lead elsewhere, or nowhere                     |
| A rule by hand sits on the new address | it is deleted                | Only a log line says so                                            |
| Renamed and renamed back               | the first rule is deleted    | No ring                                                            |
| The page is trashed or unpublished     | no rule                      | The address is broken; see [broken addresses](broken-addresses.md) |

**Order and time.** Saved together with the page or not at all. **Can it be taken back.** Rename back.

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
| A ring, or more than three steps      | 404, an error in the log | "Not found"; nobody but the log reader knows why |
| A pattern expands to something unsafe | 404                      | "Not found"                                      |
| The storefront does not ask           | its own 404              | "Not found", and the path is **not** collected   |
| `?utm_…` on the old address           | redirect without it      | The campaign is lost                             |

## Seen as a product

1. Works well: unsafe targets are refused when typed and again when used; a ring is refused when typed.
   Checked.
2. **Found:** the list of outside hosts is read from `redirect_allowed_hosts`
   (src/services/seo/redirect-target.ts:45), for which no definition exists in the settings
   specifications: the settings screen does not offer it. The operator has to create a setting with
   exactly that key. Until then no redirect to a partner's site is possible. Checked.
3. **Found:** an answer from the cache returns before a hit is counted
   (src/services/seo/redirect-resolver.ts:91), so `hitCount` grows about once per path and cache hour. A
   rule used ten thousand times a day shows a couple of dozen. Checked.
4. **Found:** a page moving onto an address deletes a rule somebody wrote by hand, with a log line and no
   audit (src/services/seo/entry-redirect.service.ts:117). Checked.
5. **Found:** an existing rule at the old address is kept even when it is disabled
   (src/services/seo/entry-redirect.service.ts:156), and a disabled exact rule also stops the patterns: the
   moved page's old address is dead. Checked.
6. Missing: "what happens to this address?", a try-it field that walks the rules and shows the steps.
7. Missing: a public lookup that answers "where to" without a redirect, for a storefront that renders on
   the server.
8. Missing: the offer of a redirect when a published page is trashed or unpublished.
9. Missing: bulk delete, and an age ("not used for a year"), which needs item 3 first.
10. To decide: 308 and 307; carrying the query string; rules per organisation.

## Operations told here

| Operation                            | Journey | Scenario document                                                                    |
| ------------------------------------ | ------- | ------------------------------------------------------------------------------------ |
| `GET /admin/links/redirects`         | J1      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_redirects.md)       |
| `POST /admin/links/redirects`        | J2, J3  | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_redirects.md)      |
| `GET /admin/links/redirects/{id}`    | J1      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_redirects_id.md)    |
| `PATCH /admin/links/redirects/{id}`  | J4      | [scenario](../../endpoints/scenarios/admin-links/PATCH_admin_links_redirects_id.md)  |
| `DELETE /admin/links/redirects/{id}` | J4      | [scenario](../../endpoints/scenarios/admin-links/DELETE_admin_links_redirects_id.md) |
