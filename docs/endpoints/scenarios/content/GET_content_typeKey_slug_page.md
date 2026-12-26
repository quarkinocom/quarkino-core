---
id: GET /content/{typeKey}/{slug}/page
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "🔴 A second reader of the same entry — and it enforces the no-fallback rule through its own code path."
---

# GET /content/{typeKey}/{slug}/page — scenarios

- **Auth:** optional
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## One request instead of four

The composed page is the entry, its breadcrumbs and its reverse relations in a single response, so a
storefront renders above the fold without a waterfall. Authentication is optional and it changes what
the page **contains** — entitlement-gated blocks — which is why the identity and the cache key must
come from the same place. A cache keyed without the identity is the disclosure.

## 🔴 It refuses a missing translation through its own code path

S20 asserts the no-fallback rule here as well as on the detail route, and that is not duplication —
it is a second reader of the same entry, and it was measured to be independent.

Sabotaging the detail route's lookup to fall back to English reddens three of the detail scenarios
and leaves this one **green**: the composed page refuses on its own. Which means the reverse is also
possible, and a fallback introduced here would undo the refusal the detail route makes without any
test on that route noticing.

## 🔒 Its breadcrumbs name only the parents the reader may read (F-653)

The page's `breadcrumbs` are the breadcrumb route's trail, and they pass the same gate for the same
reader: a members-only parent, or one in another organisation than the storefront's, cuts the
trail where it sits. The page is cached per audience and storefront, and that is the reader the
trail is built for, so a member's trail is never served to a guest. The entry itself is not read a
second time for the trail: the page has already decided it, and may be serving its teaser. Proved in
`test/endpoint/public/breadcrumb-hidden-parent.test.ts`.

## 🔒 One reader's page never answers another (#336)

The key named the entitlements held, and three readers with the same names are not the same reader: a
member of another organisation, a member in grace, and a paying member. It now carries everything the
gate reads (`entitlementFingerprint`), and the customer group whose prices the entry shows. What is one
person's alone, their reaction and favourite, is not in the cached body at all: it is put in for each
signed-in reader on the way out. Proved in `test/endpoint/public/reverse-list-reader.test.ts`.

| #   | Given / When                                                                                                     | Then                                                                                                                       | Class        |
| --- | ---------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S18 | a published entry                                                                                                | 200 with the entry composed                                                                                                | happy        |
| S19 | a draft                                                                                                          | 404 — a visitor does not get a composed draft                                                                              | notfound     |
| S20 | 🔴 `?locale=fa` with no Persian translation                                                                      | 404 with `Content-Language: fa`, through this route's own refusal — AC 1                                                   | locale       |
| S21 | 🔒 a page under a members-only parent, as a guest, then a member, then a guest again (F-653)                     | the page alone; the whole trail; the page alone, not the member's cached page                                              | feature-gate |
| S22 | 🔴 the page is read, then one author is deactivated, reactivated or erased (#251)                                | `ugc.reviews` and `ugc.comments.count` follow at once: the change refreshes the pages of the entries the account posted on |
| S23 | 🔒 two readers in turn, for each pair of member, guest, member in grace and another organisation's member (#336) | the second gets the list they get alone                                                                                    | feature-gate |
| S24 | 🔒 a reader who reacted, then a guest, then another reader (#336)                                                | `mine` is theirs, null, and `0`/`false`                                                                                    | pii          |
| S25 | 🔒 a customer of a group with its own price list, then a guest (#336)                                            | each sees their own price                                                                                                  | pii          |

**Not applicable:** `validation` (a type key and a slug), `round-trip` (read-only), `unauth` (the
auth is optional and its absence is an ordinary read), `forbidden` (a gated block is omitted rather
than refused — asserted where the entitlement fixture lives), `conflict`, `ownership`, `list`,
`pii` (the entry projection's leak assertion is on the detail route), `ratelimit`
(app default).

## 🔴 S22 — the cached aggregate follows the author's account (#251)

`ugc.reviews` and `ugc.comments.count` count only posts by a live account or a guest. The page records
nothing about its authors. Instead, the kernel's deactivation, reactivation and erasure ask the modules
before their write (`kernel.account.standingChange`), and engagement reads the entries that carry the
account's approved public posts, by the account's index, and busts their pages after the commit, in
batches of 50. For an erasure the entries are read before its posts are deleted. A cached page does
not keep a deactivated author's stars, and an entry with ten thousand reviews does not index ten
thousand authors. A merge needs nothing: it refuses an account that is not active and moves posts
between two active accounts. Tests: `test/endpoint/ugc/ugc-inactive-authors.test.ts`.
