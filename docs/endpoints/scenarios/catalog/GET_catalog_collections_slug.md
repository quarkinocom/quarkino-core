---
id: GET /catalog/collections/{slug}
auth: public
feature: "—"
test: test/endpoint/public/catalog.test.ts
dependsOn:
  - GET /catalog/collections
settings: []
i18n: n/a
notes: "An unknown edit is a 404 in the standard envelope, the same as an unknown brand or product."
---

# GET /catalog/collections/{slug} — scenarios

- **Auth:** public
- **Depends on:** `GET /catalog/collections`
- **Test:** `test/endpoint/public/catalog.test.ts`

## One edit, its pieces, and the same paging shape as a brand page

The response is a collection plus a page of member products, which is the brand page's shape with a
different parent. That symmetry is deliberate and worth keeping: a storefront renders both from one
component, and a difference in the envelope would be a difference in the client for no reason on the
server.

The member products go through the same visibility predicate as everything else, which is why the
draft scenario is asserted on the brand page rather than twice — the same query answers both, and two
tests of one rule disagree the day the rule changes.

## An unknown edit is a 404, and it is the ordinary one

Unlike a product slug, a collection slug carries no embargo value: a shop's edits are announced, not
withheld. So the 404 here is asserted as the standard envelope rather than compared byte-for-byte
against another 404. That is a deliberate difference from `GET /catalog/products/{slug}`, and the
reason is written down so it does not read as an omission.

## 🔒 A signed-in caller's answer is never publicly cached (F-057)

A guest keeps the public directive and its validator. A caller who sends a credential gets
`Cache-Control: private, max-age=0, no-store`, because the entitlement filter makes the answer theirs
(members-only entries appear for a member), and a shared cache that stored it would serve it to the
next reader. Both answers carry `Vary: Cookie, Authorization`. Proved in
`test/endpoint/public/catalog.test.ts`.

| #   | Given / When                                       | Then                                                                                                          | Class    |
| --- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------- |
| S28 | a published collection                             | 200; the collection with paging metadata                                                                      | happy    |
| S29 | an unknown slug                                    | 404 `NOT_FOUND` in the standard envelope                                                                      | notfound |
| S30 | 🔒 the same URL as a guest, then signed in (F-057) | guest: the public directive; signed in: `private, max-age=0, no-store`; `Vary: Cookie, Authorization` on both | happy    |

**Not applicable:** `validation` (a slug and paging), `round-trip` (read-only), `unauth` and
`forbidden` (public), `conflict`, `ownership`, `list` (the member paging is the brand page's contract,
asserted there), `feature-gate`, `locale`, `pii`, `ratelimit` (app default).

## The cards are read for the reader, as the grid's are (F-456)

The product cards on this page are priced for the signed-in caller: their customer group's price list,
the `?currency=` they ask for (the same parameter the grid takes) and their language, through the same
price context `GET /catalog/products` builds. A member therefore sees on this page the price the grid
shows. Test: `test/endpoint/public/catalog.test.ts`, S35 and S36. Because the answer now depends on the
reader, the route's cache directive is the reader-aware one (F-057): public for a guest, never stored for
a signed-in caller.
