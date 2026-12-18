---
id: GET /content/{typeKey}/{slug}/breadcrumb
auth: public
feature: "—"
test: test/endpoint/public/content-read.test.ts
dependsOn:
  - GET /content/{typeKey}/{slug}
settings: []
i18n: per-locale
notes: "A trail always contains the entry itself — an empty trail would be a page with no name."
---

# GET /content/{typeKey}/{slug}/breadcrumb — scenarios

- **Auth:** public
- **Depends on:** `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/public/content-read.test.ts`

## The trail is never empty

An entry with no parent still returns a one-step trail containing itself. That is worth asserting
because the natural implementation — walk up from the parent, collect what you find — returns an
empty array for a top-level entry, and a storefront rendering an empty breadcrumb shows a page with
no name where its title should be.

The step carries `kind`, the type `key`, the `slug` and the `title`, which is what a client needs
to build a link without a second request per level.

## Climbing, and the alternate path

`?via=<typeKey>:<slug>` climbs an alternate ancestor rather than the default parent — a product
reached through a collection has a different trail from the same product reached through its brand.
The `via` grammar's own validation and the multi-level climb are asserted in the breadcrumb
service's unit coverage; what belongs here is the endpoint's contract: a trail for a real entry, and
a 404 for one a visitor may not see.

## An unpublished entry has no trail

A draft is a 404, not a trail ending at its parent. The breadcrumb walks published nodes only, so a
draft in the middle of a chain shortens the trail rather than exposing itself — the same rule the
detail route applies, reached from a different query.

## A hole cuts the trail; it does not empty it (F-396)

Walking up from the entry, the first parent that is not there to name — a draft, a deleted row —
ends the trail: the nodes below it stay, and it and everything above it go. The climb by reference
field always did this. The tree's trail did not: one draft anywhere in the chain returned an empty
chain, so a leaf under a published section under a draft hub lost its section as well. Both paths
now cut at the hole. Proved by S20 in `test/endpoint/public/content-read.test.ts`.

## 🔒 A members-only entry, or another storefront's, is a 404 here (F-054)

The breadcrumb reads the entry through the same gate the entry's own page uses
(`findReadableEntry` in `content-read.service.ts`): a published entry whose `data.requires_entitlement` the reader does not hold,
and an entry that belongs to another organisation's storefront, answer **404** in the standard
envelope, byte-identical to an unknown slug. It used to answer 200 for both, so the page was closed
and its satellite stayed open. A trail would otherwise print the title of an entry the visitor cannot open. A member whose entitlements open the page reads this surface
too. Proved in `test/endpoint/public/members-only-entry-surfaces.test.ts` (guest, signed-in non-member, member, other storefront).

## 🔒 A parent the reader may not read is not named (F-653)

F-054 gated the entry; its parents were still read with the published-and-unrestricted filter
alone. A public page under a members-only hub printed the hub's title and slug to a guest whose own
request for the hub is a 404, and a page on one storefront whose parent field pointed into another
organisation printed that organisation's title. Each parent now passes the reader's gate
(`entryReaderCheck` in `content-read.service.ts`, the second half of `findReadableEntry`), and the
first one that fails cuts the trail exactly as a hole does above: what is below it stays, it and
what is above it go. `?via` climbs above its named ancestor through the same gate. A draft or
role-restricted parent was cut before this too; those cases stay as controls.

A parent in another organisation can only come from a reference field: the tree refuses one at
write, the reference validator does not. Proved in
`test/endpoint/public/breadcrumb-hidden-parent.test.ts`, each leak as two answers to one reader:
the parent's own breadcrumb is a 404, and its title is not in the child's trail.

| #   | Given / When                                                                                                    | Then                                                         | Class        |
| --- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------ |
| S16 | a published entry with no parent                                                                                | 200; a one-step trail naming the entry itself                | happy        |
| S17 | a draft, and an unknown slug                                                                                    | 404 for both                                                 | notfound     |
| S18 | 🔒 a members-only entry, as a guest and as a signed-in non-member (F-054)                                       | 404, the unknown-slug envelope                               | notfound     |
| S19 | 🔒 the same entry as a member; a public entry on another organisation's storefront (F-054)                      | 200 for the member; 404 on the foreign storefront            | feature-gate |
| S20 | a tree chain root → draft → section → leaf, read at the leaf (F-396)                                            | 200; the trail is section, leaf                              | happy        |
| S21 | 🔒 home → members-only hub → page, read at the page by a guest and a non-member (F-653)                         | 200; the trail is the page alone; the hub's own trail is 404 | feature-gate |
| S22 | 🔒 the same, read by a member (F-653)                                                                           | 200; home, hub, page                                         | feature-gate |
| S23 | 🔒 a beta page whose parent field names a root entry, on beta's storefront; then for the whole instance (F-653) | the page alone on the storefront; both for the instance      | feature-gate |
| S24 | 🔒 `?via=guide:hub` where the hub's parent is members-only, guest then member (F-653)                           | hub, page for the guest; vault, hub, page for the member     | feature-gate |
| S25 | 🔒 a tree root → members-only → section → leaf, guest then member (F-653)                                       | section, leaf for the guest; the whole chain for the member  | feature-gate |
| S26 | a draft parent, and a parent restricted to a role, climbed by reference (control)                               | the page alone for both                                      | happy        |

**Not applicable:** `validation` (`?via` is validated by its own schema and asserted where its
grammar lives; an unmatched slug is S17's 404), `round-trip` (read-only), `unauth` and `forbidden`
(public), `conflict`, `ownership`, `list`, `locale` (negotiated by the same rule as
the detail route, asserted there), `pii`, `ratelimit` (app default).
