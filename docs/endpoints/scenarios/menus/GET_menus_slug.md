---
id: GET /menus/{slug}
auth: public
feature: "—"
test: test/endpoint/public/menus.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Since #1096 every depth is the PublicMenuItem component, so the schema and the mapper both keep row ids out."
---

# GET /menus/{slug} — scenarios

- **Auth:** public · **Test:** `test/endpoint/public/menus.test.ts`

## A disabled parent hides its children, and that is the assertion worth having

`buildItemTree(items, true)` filters inactive rows **and then** drops any node whose parent did not
survive the filter. Without the second half, a live child of a retired parent is promoted to a root —
a link an operator believed they had taken down, back at the top level of the navigation, on every
page of the site.

The fixture therefore contains exactly that: an inactive "Clearance" with an **active** child. A test
whose disabled item happened to be a leaf would pass against the broken version.

## 🔴 Which layer keeps a row id out — it used to depend on the depth

Until #1096 the schema declared the nested levels as

```ts
children: { type: "array", items: { type: "object", additionalProperties: true } }
```

so `publicMenuItemSchema` typed the first level and Fastify stripped **nothing** below the root. What
kept `id`, `isActive`, `sortOrder` and `iconAssetId` out of a nested node was `toPublicNode`, which
builds each node field by field — and it was the only thing that did.

The node is now the shared `PublicMenuItem` component and its `children` are `$ref`s to it, so the
schema filters every depth as well. S5 still walks the whole tree and asserts the key set at **every**
depth, and the fixture is still required to reach depth 2 before the assertion means anything — but it
no longer rests on one layer.

## An icon is a URL or a slug, never an id

An uploaded icon becomes a proxied `/media/{id}` URL and an icon-package icon passes through as a
slug. The asset id does reach the client — inside the URL, which is the point of the proxy — but
never as a field, so a client cannot address the bucket with it. S4 asserts both halves and the
`null` case.

## Not applicable

`validation` — the route declares `params` and **no** `querystring`, so Fastify validates nothing
there and a stray `?utm_source=` is ignored. That is asserted (S8) rather than skipped, because the
collection route one file over refuses the same parameter, and a difference between two sibling
endpoints is worth being deliberate about.

Also not applicable: `round-trip` (a read), `conflict`, `unauth`/`forbidden`/`ownership` (public
navigation), `list` (a single resource — the collection is its own endpoint), `feature-gate`,
`locale` (`Menu.locale` exists as forward-compatibility and nothing negotiates on it yet),
`ratelimit` (the public tier's).

| #   | Given / When                                                          | Then                                                                                     | Class    |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------- |
| S1  | a menu whose roots were written in reverse of their sort order        | 200, roots and children both ordered by `sortOrder`                                      | happy    |
| S2  | 🔴 an inactive item with an ACTIVE child                              | neither appears — a live child is hidden with its ancestor, not promoted to a root       | happy    |
| S3  | a second menu with a different layout                                 | 200 with its own slug, name, layout and location                                         | happy    |
| S4  | an item with an asset icon, one with a package slug, one with neither | a proxied `/media/{id}` URL, `{ slug }`, and `null` — and no `iconAssetId` field         | pii      |
| S5  | 🔴 every node of the tree, by key set                                 | exactly eight fields at every depth, including depth 2 where the schema strips nothing   | pii      |
| S6  | the current ETag, then a different menu                               | 304 with an empty body; `public, max-age=300`; a different menu is a different validator | happy    |
| S7  | an unknown slug and an INACTIVE menu                                  | two identical 404s, and the inactive menu's item labels appear nowhere in the body       | notfound |
| S8  | a stray `?utm_source=`                                                | 200 — this route declares no query contract, unlike its collection sibling               | happy    |

## Coverage referenced rather than repeated

`test/integration/menu-cache.test.ts` owns the cache pair: an admin write invalidates the assembled
menu, and the ETag moves with it. Nothing here asserts a change made with `prisma` directly, because
only the admin write path busts the Redis key — a raw update would leave the endpoint serving the old
tree and the test would be measuring the cache rather than the endpoint.

## Sabotage

`buildItemTree(items, true)` → `false` → S2 red. `toPublicNode` given an `id` and an `isActive` →
S5 red **while the nested levels were open**. Since #1096 that sabotage alone stays green — the
component drops both keys, which is the point — and S5 goes red only when the mapper leaks AND the
node's `children` are reopened. Every anchor asserted unique; each restored with `git checkout --` on
the explicit path.

## An href stored before #939 is dropped here, not served

This is the **public, tokenless** read, and it is where a stored `javascript:` or `data:` href would
have reached a browser — as the `href` of an anchor this same response hands `target` and `rel` for.

Since #939 the write refuses those, and this read drops what is already stored: an item whose href
would not be accepted today is served with `href: null` and **keeps its label and its place in the
tree**. Removing the item would silently change a site's navigation; serving the href would leave the
payload live for every row written before the guard existed.

The admin read is where the disagreement is reported (`hrefNavigable: false`), because that is where
somebody can act on it. Asserted from `test/endpoint/admin/menus-and-items.test.ts` S3d, which writes
the legacy row the only way it can now be written — directly.
