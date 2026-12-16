---
id: POST /admin/entries/{id}/translations/link
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - GET /admin/entries/{id}/translations
settings: []
i18n: error messages only
notes: "Merges two GROUPS, not two entries — every sister of the target moves. Same type or 422; overlapping locales or 409; already-linked is a 200 no-op."
---

# POST /admin/entries/{id}/translations/link — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `GET /admin/entries/{id}/translations`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`

## It links groups, and the body names one entry

`linkAsSisters` moves **every** entry sharing the target's `translationGroupId` into the caller's
group:

```ts
await prisma.entry.updateMany({
  where: { translationGroupId: b.translationGroupId },
  data: { translationGroupId: a.translationGroupId },
});
```

So linking an `en` entry to a `fa` entry that already has a `de` sister brings the `de` one along.
That is right — a sisterhood is an equivalence class, and half a merge would be worse — but it means
a scenario built from two lone entries cannot see the behaviour at all. The scenario here links a
singleton to a **pair** and asserts all three end up in one group.

It also means the 409 is computed over the whole locale sets, not over the two named entries: the
conflict is raised by any locale collision between the groups, and the message names the colliding
locale.

## Symmetric and idempotent, both by construction rather than by check

Symmetric, because the result is a shared `translationGroupId` and neither side holds a pointer to
the other — so the assertion is that `GET …/translations` on **either** entry returns the same group.
Idempotent, because `a.translationGroupId === b.translationGroupId` short-circuits to the group view;
this also makes linking an entry to **itself** a 200 no-op, which is a nonsense request answered
harmlessly. Considered and left alone: rejecting it would add a branch to protect nobody.

## The type check is a 422 and the locale check is a 409

Different classes of wrong. A type mismatch is a malformed relationship — a product is not a
translation of an article — and comes back as `422` with `targetEntryId` in `details.fields`. A
locale collision is a state conflict: both entries are fine, the merge is not possible right now, and
deleting one of them would make it possible. `409`.

## Not applicable

- **list**, **feature-gate**, **ratelimit**, **pii** — not a collection, no flag, no limiter, no user
  in the payload.
- **locale** — error messages only.

## Scenarios

| #   | Given / When                                          | Then                                                                       | Class                  |
| --- | ----------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------- |
| S1  | An `en` singleton linked to a `fa` entry              | 200; one group of two; both rows carry the caller's `translationGroupId`   | `happy` · `round-trip` |
| S2  | A singleton linked to a group of two                  | 200; **all three** in one group — the target's sisters move too            | `happy` · `round-trip` |
| S3  | `GET …/translations` on either side afterwards        | the same `groupId` and the same member set — symmetric                     | `round-trip`           |
| S4  | The same link sent twice                              | 200 both times, same group, no extra movement                              | `conflict`             |
| S5  | An entry linked to itself                             | 200 no-op, group unchanged                                                 | `conflict`             |
| S6  | Two groups each holding a `fa` entry                  | 409 `entry.translation_locale_exists` naming `fa`; **neither** group moved | `conflict`             |
| S7  | A target of a different content type                  | 422 with `details.fields.targetEntryId`; nothing moved                     | `validation`           |
| S8  | A body with no `targetEntryId`                        | 400 `REQUEST_VALIDATION` with `details.fields`                             | `validation`           |
| S9  | A target id naming nothing, and a soft-deleted target | 404 both; nothing moved                                                    | `notfound`             |
| S10 | An unknown entry in the path                          | 404                                                                        | `notfound`             |
| S11 | No cookie, then a garbage token                       | 401 both; nothing moved                                                    | `unauth`               |
| S12 | An admin holding `media:manage` only                  | 403; nothing moved                                                         | `forbidden`            |
| S13 | An audit row after a link                             | one `content.translation_linked` event naming both group ids               | `round-trip`           |
