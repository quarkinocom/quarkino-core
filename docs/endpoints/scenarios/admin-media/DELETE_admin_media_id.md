---
id: DELETE /admin/media/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn:
  - POST /admin/media/
  - GET /admin/media/{id}/usages
settings: []
i18n: n/a
notes: "Refused while anything is attached; force proceeds and is audited. The public page renders null rather than a broken URL, and the proxy 404s — AC3 holds, end to end."
---

# DELETE /admin/media/{id} — scenarios

- **Auth:** admin · **Permission:** `media.destroy`
- **Depends on:** `POST /admin/media/`, `GET /admin/media/{id}/usages`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## Refused, not cascaded — and the reasons agree with each other

The service says why, and all three reasons point the same way: it is what content systems do, name the
references and ask the operator to unlink; it is already this repository's answer elsewhere, where
removing an item field that still holds values is refused, named and audited; and content-addressed
keys make a cascade _unsafe_, because two assets may share bytes and deleting the object because one of
them went is how the other one breaks.

`?force=true` proceeds and records an audit row carrying the attachment count and the original name.
The audit is the point: a destructive override that leaves no trace is indistinguishable afterwards
from a delete that was never blocked.

## Two guards, and only one of them has a reader

```ts
const attached = await countUsages(id);              // the attachment index — GET …/usages shows this
if (attached > 0 && !options.force) throw new ConflictError(…);
if (!options.force) {
  const references = await countAssetReferences(id); // the domains the mirror does not cover
  if (references > 0) throw new ConflictError(…);
}
```

Two different `ConflictError`s with two different messages. The first is explainable — the operator can
read the usages. The second is not on any page. Fail-closed is the right direction to be incomplete in,
and it is recorded in the usages document rather than filed as a defect.

## The order of the two writes is a decision with a stated loser

> The ROW first, then the objects. The other order leaves a row pointing at nothing when the storage
> call fails, which is a broken asset every reader of it will trip over; this order leaves an
> unreferenced object instead, which costs money and nothing else.

And before any object is removed, `countOtherAssetsWithChecksum` asks whether another asset shares
these bytes — checked rather than assumed, because the upload dedupe makes a collision rare and _rare_
is not a property to delete somebody's files on. S6 seeds that case directly: two assets, one object,
delete one, and the survivor's bytes must still be there.

## AC3, asserted the whole way to the public page

The criterion asks that a delete never leave a public page rendering a broken variant URL. It does not,
and every step is asserted rather than assumed:

```
GET /content/{type}/{slug}     before → fields.hero = { id, url: "/media/<id>/webp", variants: {…} }
DELETE /admin/media/{id}              → 409 "That file is used in 1 place(s)…"
DELETE /admin/media/{id}?force=true   → 204
GET /content/{type}/{slug}     after  → fields.hero = null          ← resolved away, not a dead link
GET /media/{id}/webp                  → 404 { code: "NOT_FOUND" }
audit_logs                            → media.force_deleted { forced: true, attachments: 1, cause: "operator", originalName: "a.png" }
```

`fields.hero: null` is the assertion that matters. The entry's JSON still holds the asset id — it is
not a foreign key and nothing rewrites it — so the guarantee is made by the **resolver**, which drops a
reference it cannot resolve. A test that stopped at the 204 would have proved none of this.

## Not applicable

- **validation** — no body; `?force` is a boolean the schema defaults.
- **pii**, **round-trip body** — 204 carries none; the round trip is the re-read.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, not a collection, nothing translatable.

## Scenarios

| #   | Given / When                                                | Then                                                                                        | Class                  |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | An asset nothing uses                                       | 204; the row is gone and its five objects are gone                                          | `happy` · `round-trip` |
| S2  | An asset a published entry's field holds                    | `409 CONFLICT` naming the count; the row and every object survive                           | `conflict`             |
| S3  | 🔴 The same asset with `?force=true`                        | 204; the row and objects are gone, and an audit row records the count and the original name | `round-trip`           |
| S4  | 🔴 The public page after the force                          | `fields.hero` is **null**, not a dead URL; `/media/{id}/webp` is a clean 404 (AC3)          | `round-trip`           |
| S5  | The same asset deleted twice; then an id that names nothing | 404 both, in the envelope, not 500                                                          | `notfound`             |
| S6  | 🔴 Two assets sharing one object, one deleted               | 204; the survivor's row keeps its variants and its bytes are still in storage               | `round-trip`           |
| S7  | No cookie, then a garbage token                             | 401 both; the row survives                                                                  | `unauth`               |
| S8  | An admin holding `content:manage` only                      | 403; the row survives                                                                       | `forbidden`            |
