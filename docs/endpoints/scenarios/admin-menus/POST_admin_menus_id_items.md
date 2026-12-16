---
id: POST /admin/menus/{id}/items
auth: admin
feature: menus
test: test/endpoint/admin/menus-and-items.test.ts
dependsOn:
  - POST /admin/menus/
settings: []
i18n: n/a
notes: "A new item is appended after its last sibling UNDER ITS PARENT, under an advisory lock on that scope; sortOrder is not an input (#936). an href is validated by the shared `navigableTarget` and stored normalised; the link type decides which verdict is acceptable (#939)."
---

# POST /admin/menus/{id}/items — scenarios

- **Auth:** admin · **Permission:** `menus.create` · **Feature:** `menus`
- **Depends on:** `POST /admin/menus/`
- **Test:** `test/endpoint/admin/menus-and-items.test.ts`

## Three link types, and none of them points at an entry

`MenuLinkType` is `INTERNAL` (a site-relative path the front end resolves), `EXTERNAL` (an absolute URL
to another site) and `NONE` (a heading whose only purpose is to hold children). `resolveLinkHref`
decides three things: whether an href is REQUIRED for the type, whether the destination is somewhere a
browser can go at all, and whether it is the KIND the link type promises.

🔴 **Until #939 it checked only the first.** An `INTERNAL` item accepted an absolute off-site URL, an
`EXTERNAL` item accepted a relative path, and both accepted `javascript:` and `data:text/html,…`,
which the **public, tokenless** read then served verbatim to every visitor — as the `href` of an anchor
the same response hands `target` and `rel` for. The ordinary front end renders it and the visitor gets
script execution in the site's own origin, from the site's own navigation bar.

The repair is not a menu predicate. It is `navigableTarget` in `src/services/seo/redirect-target.ts`,
which already answers this exact question for redirects and short links against an evasion corpus
written before the code (`test/fixtures/open-redirect-corpus.ts`). A fourth local implementation would
have been a fourth chance to get `//evil.example`, `/\evil.example` and `ht\ttps://…` wrong — and the
sabotage proved it: a `startsWith("javascript:")` version passes every plain case and fails the
mixed-case one.

**Two questions, and only one of them is shared.** _Is this navigable at all?_ — scheme, userinfo,
control characters, the protocol-relative shapes — is asked by every surface and answered identically.
_May it leave for THAT host?_ is asked only by a redirect and a short link, which send a visitor away
from a URL on our own domain; a menu item is a visible anchor and linking out is the feature. So a menu
passes `allowedHosts: null`, which means "any host, every other rule still applies".

**What is stored is the string a browser would follow.** Control characters are removed before the
decision, exactly as a browser removes them, so `ht\ttps://x` is judged — and stored — as
`https://x`. Storing the raw input would leave the verdict and the stored value about two different
strings, which is the failure the validator's own header opens by describing.

**Rows written before #939** are not refused and not deleted. The public read serves them with
`href: null` — the label still renders, the tree keeps its shape, and the payload is gone the moment
this ships — and the admin read carries `hrefNavigable: false` so an operator can find and fix them.
That is deliberately NOT wave 6's "report, do not refuse" precedent: an unquotable shipping rate is an
operational disagreement, and this is script execution.

**Every field refusal on this endpoint is now one envelope.** `422 VALIDATION_FAILED` with
`details.fields` naming the field the operator typed — the href rules, the icon pair, and an
`iconAssetId` that names nothing (a NAMED reference is a 422 with its field, never a 404: the resource
this request addresses is the menu item). It used to be a `400 BAD_REQUEST` carrying no field at all,
which left the panel unable to attach half of this endpoint's own errors.

🔴 **The bundle's AC 3 asks about "an item pointing at an unpublished or deleted entry".** No such
item can exist: there is no `ENTRY` link type and no entry id on a menu item. An `INTERNAL` item holds
a **path string**, and the menu has no reference to check, so it cannot 404 the visitor's request and
cannot prune itself. The criterion describes a feature this system does not have, and the honest
restatement is the one this document tests: a menu stores a path, and a path to a deleted page is a
link the front end resolves to a 404 — which is the documented rule, by construction.

The analogous case that _is_ real is the **icon**, which is a genuine foreign key to an `Asset`, and it
is covered from the item-update document (#935).

## Icon: one of two, never both

`assertIconChoice(iconSlug, iconAssetId)` refuses a request carrying both — a named icon from the set
and an uploaded asset are two answers to one question, and storing both would leave the renderer
picking. `assertAssetExists` refuses an id that names nothing, so an icon can never dangle at creation
time.

`test/integration/menu-icon-svg.test.ts` owns the uploaded icon's own contract — sanitisation, the
strict CSP it is served under, and the `DOCTYPE`/`ENTITY` refusal that closes XXE. Referenced, not
repeated.

## A new item takes the next position under its parent

`createMenuItem` appends: `max(sortOrder) + 1` over the pair `(menu, parent)`, or `0` when that scope
is empty, inside the transaction that creates. It used to write `sortOrder` only when the caller sent
one and the column defaults to `0`, so three items added the ordinary way all sat at `0` and their
rendered order was a tie-break — **#936**.

This surface is where that bit without any special setup, which is what made it the sharpest of the
four: the tie was the **starting** state, so the first drag reordered a set that already collided.

**The scope is the pair, not the menu.** A child restarts at `0` and does not disturb the roots. A
scope of `{ menuId }` alone would compile, append after the deepest sibling anywhere in the tree, and
produce gaps rather than ties — which no ordering assertion notices, so it is written down here.

**`max + 1`, not `count()`.** They agree on every input until something is deleted; with items at
`0,1,2` the survivors of a delete are `1,2` and there are two of them, so a count hands the next
create a `2` that a live row still holds. S6b is the scenario that separates them.

**Parallel creates are serialised** with a `pg_advisory_xact_lock` on that scope — `max + 1` read
outside a lock is a check-then-act, measured at `[0,0,0,0,4,5]` for six parallel creates on the
identically-shaped spec surface. S6c asserts it.

**`sortOrder` is no longer an accepted input**, here or on the update. The reorder is the one writer
that takes an order from an operator, and it is total since #975; a supplied index is a position that
is a permutation of nothing. `docs/api-versioning.md` carries the row. The neighbouring geo surface
reached the same conclusion before this wave — `division.schemas.ts` says a create that took a
`sortOrder` "would let one caller renumber a set another was ordering" — and what was missing there is
that leaving it out is only half of it: something still has to assign one.

## Depth is bounded, and the bound is checked against the SUBTREE

`assertPlacement(items, parentId, 0)` — height `0`, because a new item is a leaf. The same function
does the work for a reparent with the moved item's real subtree height, which is why a reparent can be
refused for depth when a create at the same place would succeed.
`test/integration/admin-menu-items.test.ts` owns the over-depth case.

## Not applicable

- **conflict** — nothing about an item is unique; two identical items are a valid, if odd, menu.
- **ownership**, **ratelimit**, **list**, **locale** — no per-actor scoping, no limiter, not a
  collection, nothing translatable.

## Scenarios

| #   | Given / When                                                                                       | Then                                                                                                       | Class                  |
| --- | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | An `INTERNAL` item with an href                                                                    | 201; the row persists and the public menu carries it                                                       | `happy` · `round-trip` |
| S2  | A `NONE` heading with a child under it                                                             | 201 each; the child is nested under the heading in both trees                                              | `happy` · `round-trip` |
| S3  | An `INTERNAL` with no href; a whitespace-only href; a `NONE` with one                              | 422 `VALIDATION_FAILED` each, `details.fields.href`; nothing written                                       | `validation`           |
| S3b | Ten never-navigable hrefs × both link types, then an off-site `INTERNAL` and a relative `EXTERNAL` | 422 each, and the refusal is about where it GOES, not the type mismatch (#939)                             | `validation`           |
| S3c | A PATCH supplying only a bad href; then one supplying only a `linkType` the row's href fails       | 422 each; the row keeps its href and its type                                                              | `validation`           |
| S3d | A row written directly with `javascript:`, as the rows predating #939 were                         | the public read serves it with `href: null` and keeps the item; the admin read says `hrefNavigable: false` | `round-trip`           |
| S4  | Both `iconSlug` and `iconAssetId`; then an `iconAssetId` that names nothing                        | 422 each — the pair names BOTH fields, the ghost names `iconAssetId`                                       | `validation`           |
| S5  | 🔴 A `parentId` belonging to **another menu** (AC1)                                                | 400 "Parent item does not belong to this menu."; neither menu gains an item                                | `validation`           |
| S6  | Three items created the ordinary way, then two children of the first                               | roots are `0,1,2`, the children restart at `0,1` — the scope is the pair (#936)                            | `round-trip`           |
| S6b | Items `0,1,2` → delete the first → create                                                          | 🔴 the new item is `3`, not `2` — `max + 1`, not `count()` (#936)                                          | `round-trip`           |
| S6c | Six creates fired in parallel at one menu                                                          | 🔴 six distinct positions; the scope is locked for the read-then-write (#936)                              | `round-trip`           |
| S6d | A create body carrying `sortOrder`                                                                 | 400 `REQUEST_VALIDATION` — the position is assigned, not supplied (#936)                                   | `validation`           |
| S7  | A menu id that names nothing                                                                       | 404 in the envelope, not 500                                                                               | `notfound`             |
| S8  | The `menus` feature disabled                                                                       | 404                                                                                                        | `feature-gate`         |
| S9  | No cookie, then a garbage token                                                                    | 401 both; nothing written                                                                                  | `unauth`               |
| S10 | An admin holding `content:manage` only                                                             | 403; nothing written                                                                                       | `forbidden`            |
| S11 | The 201 body                                                                                       | no `passwordHash`, token or e-mail                                                                         | `pii`                  |
