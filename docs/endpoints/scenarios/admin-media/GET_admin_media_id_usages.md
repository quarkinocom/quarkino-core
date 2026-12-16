---
id: GET /admin/media/{id}/usages
auth: admin
feature: "—"
test: test/endpoint/admin/media-library.test.ts
dependsOn:
  - POST /admin/media/
settings: []
i18n: n/a
notes: "The list an operator reads BEFORE forcing a deletion. Deliberately not paginated: page 2 of what will break is not an answer anybody can act on."
---

# GET /admin/media/{id}/usages — scenarios

- **Auth:** admin · **Permission:** `media.view`
- **Depends on:** `POST /admin/media/`
- **Test:** `test/endpoint/admin/media-library.test.ts`

## Not paginated, on purpose

The schema's own comment says why, and it is the rare case where the absence of pagination is the
feature: this is what an operator reads before deciding whether to force a deletion, and _page 2 of
"what will break"_ is not an answer anybody can act on. So the **list** class does not apply here in
its usual form, and the scenario that would have tested paging tests instead that a many-usage asset
returns all of them.

## It reads the attachment index, which is the same thing the delete guard reads

`usagesOf(id)` queries the polymorphic `Attachment` join — one indexed lookup, replacing the
`LIKE '%id%'` scan over every entry's JSON it was built to remove. The delete guard counts the same
rows. That is what makes the pair honest: the 409 an operator gets and the list they read to
understand it are derived from one source, so a usage that blocks a delete is always a usage they can
see.

S3 asserts exactly that correspondence — the count in the refusal message equals the `total` here —
because two counts from two queries drifting apart is how "it says it is used but shows nothing"
happens.

The row shape is `{ownerType, ownerId, group, sortOrder}`. `group` is the field key the asset was
attached under, which is what makes the answer actionable: "entry X, field `hero`" is a place a person
can go and unlink.

## What it does not cover, and why that is a real limit

The index covers the domains that write `Attachment` rows. `deleteMedia` also consults
`countAssetReferences` for the domains the mirror does not yet reach, so a reference nothing has
indexed still cannot be deleted out from under — but it does **not** appear in this list. An operator
can therefore meet a 409 whose cause is not on the page they were given to explain it. Recorded here
rather than filed: the delete guard is fail-closed, which is the right direction to be incomplete in,
and the fix is to widen the index rather than to weaken the guard.

## Not applicable

- **round-trip**, **conflict**, **validation** — a read with one path parameter and no body.
- **ownership**, **feature-gate**, **ratelimit**, **locale** — no per-actor scoping, no flag, no
  limiter, nothing translatable.

## Scenarios

| #   | Given / When                                     | Then                                                               | Class            |
| --- | ------------------------------------------------ | ------------------------------------------------------------------ | ---------------- |
| S1  | An asset nothing uses                            | `200 {usages: [], total: 0}` — not a 404                           | `happy` · `list` |
| S2  | An asset held by a published entry's image field | one row naming the entry id and the field key as `group`           | `happy`          |
| S3  | 🔴 The same asset's `DELETE` refusal             | the 409's count and this endpoint's `total` are the same number    | `happy`          |
| S4  | An asset used in three places                    | all three rows, unpaginated                                        | `list`           |
| S5  | An id that names nothing                         | 404 in the envelope, not 500                                       | `notfound`       |
| S6  | The body                                         | no `storageKey`, no bucket URL, no owner e-mail or name — ids only | `pii`            |
| S7  | No cookie, then a garbage token                  | 401 both                                                           | `unauth`         |
| S8  | An admin holding `content:manage` only           | 403                                                                | `forbidden`      |
