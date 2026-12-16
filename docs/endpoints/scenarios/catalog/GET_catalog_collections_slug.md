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

| #   | Given / When           | Then                                     | Class    |
| --- | ---------------------- | ---------------------------------------- | -------- |
| S28 | a published collection | 200; the collection with paging metadata | happy    |
| S29 | an unknown slug        | 404 `NOT_FOUND` in the standard envelope | notfound |

**Not applicable:** `validation` (a slug and paging), `round-trip` (read-only), `unauth` and
`forbidden` (public), `conflict`, `ownership`, `list` (the member paging is the brand page's contract,
asserted there), `feature-gate`, `locale`, `pii`, `ratelimit` (app default).
