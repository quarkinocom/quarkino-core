# Broken addresses

Every address a visitor asked for and nobody answered is kept once, with how often and from where. An
editor works the list from the top: send the address somewhere, or say "not ours". It is the queue that
the [redirects](redirects.md) are made from.

## Who, and what must be true first

- **This list, reading included, is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`. It holds what visitors asked for on every organisation's pages, and where they came from.
- **Editor**: `links.list` to see, `links.create` to make a redirect, `links.edit` to dismiss and restore.
- **Visitor**: asks by GET or HEAD for what does not exist **at the API**. A 404 page drawn by the
  storefront alone is not seen here.
- Settings: `not_found_max_paths` (5000, at least 10), `not_found_resurface_after_hits` (0 is never).
  Both are offered on the settings screen, group `seo` (see below).

## The map

```mermaid
stateDiagram-v2
  [*] --> Waiting: first visit, no rule
  Waiting --> Waiting: more visits, hits grow
  Waiting --> Dismissed: dismissed, or a redirect is made
  Dismissed --> Waiting: restored
  Dismissed --> Waiting: enough new hits, when the setting says so
  Waiting --> [*]: list full, fewest hits leave first
  Dismissed --> [*]: list full, after the waiting ones
```

## Journeys

### J1. See what visitors could not find

**Where they are.** Content, Links, Broken addresses. Nothing has to be started.

1. The list → `GET /admin/links/not-found` → most hits first, then latest; only waiting ones unless
   `dismissed=true`; `search` in the path; also by first seen or path. Each row: path, hits, last page it
   came from, first and last time.

**Result.** The editor knows where visitors fail.

**If, and else.**

| What is different                        | The answer | What the person sees                                 | What they can do                               |
| ---------------------------------------- | ---------- | ---------------------------------------------------- | ---------------------------------------------- |
| None                                     | 200, empty | "No broken addresses". Or: the storefront never asks | Try a wrong address on the site and look again |
| `/wp-login.php` and hundreds of its kind | 200        | Robots fill the top                                  | Dismiss one by one; no bulk                    |
| Short-link keys and sitemap parts        | 200        | `/s/abc` and wrong sitemap parts are rows here too   | Dismiss                                        |
| No "came from"                           | 200        | Nothing: typed, or hidden by the browser             |                                                |
| Acting for one organisation of several   | 403        | "The instance's, not one organisation's"             | Act in the instance's own organisation         |
| Persian paths                            | 200        | As letters                                           |                                                |

**What else changes.** Nothing; a visitor's address and browser are never stored.

**Order and time.** Two visits at once count two. A failure to note a visit is only logged; the visitor's
404 is the same. At the ceiling the list is cut to nine tenths: not dismissed first, fewest hits first,
oldest first.

**Can it be taken back.** Reading only.

### J2. Send it to a page

1. On the row, "redirect": choose the target, 301 or 302, a note →
   `POST /admin/links/not-found/{id}/redirect` `{target, statusCode?, note?}` → 201 with the redirect,
   always an exact one from the row's path.
2. The row leaves the list: it is now dismissed.

**Result.** The next visitor arrives.

**If, and else.**

| What is different                                              | The answer                             | What the person sees            | What they can do                                          |
| -------------------------------------------------------------- | -------------------------------------- | ------------------------------- | --------------------------------------------------------- |
| Any refusal of a target                                        | 422 as in [redirects J2](redirects.md) | The target field; the row stays | Correct it                                                |
| A rule for the path exists (disabled, or its target is unsafe) | 409 `redirect.source_exists`           | It is in the rules              | Enable or change that one, then dismiss by hand           |
| It would lead back                                             | 409 `redirect.would_loop`              |                                 |                                                           |
| The row is gone (evicted)                                      | 404 `links.not_found_path_missing`     | Reload                          | Make the rule by hand                                     |
| The answer is lost                                             | the rule exists                        | The row may be there or not     | Reload; a repeat answers 409                              |
| A whole family is broken                                       | 201 for one                            | Only one is solved              | A pattern, in the rules; then dismiss the rest one by one |

**What else changes.** The rule and the dismissal are written together or not at all (#349). Audit of the redirect and
of the resolved address, which names the redirect; the redirect cache is dropped.

**Order and time.** Rule first, dismissal second, not one transaction: between them a failure leaves a rule
and a waiting row. Harmless: dismiss it.

**Can it be taken back.** Delete the rule; the row stays dismissed until restored.

### J3. Say it is not ours, and change one's mind

1. `POST /admin/links/not-found/{id}/dismiss` → 200, the row with the date.
2. Under "Dismissed", `POST /admin/links/not-found/{id}/restore` → 200, waiting again.

**If, and else.**

| What is different    | The answer                         | What the person sees | What they can do |
| -------------------- | ---------------------------------- | -------------------- | ---------------- |
| Second click         | 200 again                          | The same             | Safe             |
| Gone                 | 404 `links.not_found_path_missing` | Reload               |                  |
| Without `links.edit` | 403                                | No button            |                  |

**Result.** Dismissed stays dismissed while hits go on counting, unless the setting brings it back after
that many.

**What else changes.** Audit for both. **Order and time.** A visit at the same moment is counted and does
not undo the dismissal. **Can it be taken back.** Each by the other.

## Seen as a product

1. Works well: one row per path, sorted by harm, nothing about the visitor kept. Checked.
2. **Fixed (F-217):** `not_found_max_paths` (5000, at least 10) and `not_found_resurface_after_hits` (0 is never) are declared in the settings specifications (src/services/settings/read-setting-specs.ts), group `seo`, so `GET /admin/settings` lists them and the operator edits them with `PATCH /admin/settings/{key}`; their defaults are what the reader used.
3. Missing: dismiss many. Robots' requests are the usual content of such a list.
4. Missing: patterns to ignore for ever (`*.php`).
5. Missing: an age. A path last asked for two years ago still stands where its hits put it.
6. Missing: a suggestion of the target, from the slug.
7. To decide: the storefront must be told to ask the API before it draws its 404; without that the list
   stays empty and looks like good news.

## Operations told here

| Operation                                   | Journey | Scenario document                                                                           |
| ------------------------------------------- | ------- | ------------------------------------------------------------------------------------------- |
| `GET /admin/links/not-found`                | J1      | [scenario](../../endpoints/scenarios/admin-links/GET_admin_links_not-found.md)              |
| `POST /admin/links/not-found/{id}/redirect` | J2      | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_not-found_id_redirect.md) |
| `POST /admin/links/not-found/{id}/dismiss`  | J3      | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_not-found_id_dismiss.md)  |
| `POST /admin/links/not-found/{id}/restore`  | J3      | [scenario](../../endpoints/scenarios/admin-links/POST_admin_links_not-found_id_restore.md)  |
