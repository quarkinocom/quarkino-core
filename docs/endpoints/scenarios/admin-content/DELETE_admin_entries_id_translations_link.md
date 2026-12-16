---
id: DELETE /admin/entries/{id}/translations/link
auth: admin
feature: "—"
test: test/endpoint/admin/entry-prices-specs-terms-translations.test.ts
dependsOn:
  - POST /admin/entries/{id}/translations/link
settings: []
i18n: error messages only
notes: "Detaches ONE entry into a fresh singleton group; the sisters it leaves stay together. Always succeeds — an unlinked entry is already a singleton, so there is no 409."
---

# DELETE /admin/entries/{id}/translations/link — scenarios

- **Auth:** admin · **Permission:** `content.*.edit`
- **Depends on:** `POST /admin/entries/{id}/translations/link`
- **Test:** `test/endpoint/admin/entry-prices-specs-terms-translations.test.ts`

## Detach one, not dissolve the group

The entry named in the path gets a **new** `translationGroupId`; everybody else keeps the old one.
On a group of two that reads as "unlink them from each other", which is where AC3's _"unlinking
removes both directions"_ comes from — and on a group of three it is visibly not a dissolution. The
scenario uses three sisters and asserts the remaining two are still each other's, because a group of
two cannot distinguish "detach the one you named" from "break the group up".

The new group id is a `randomUUID()` rather than a database default, so it does not collide with the
cuid-shaped ids the rest of the entries carry — cosmetic, but it makes an unlinked group obvious in
a table dump, and a scenario asserts the id **changed** rather than asserting its shape.

## There is no failure mode except the entry not existing

An already-singleton entry is unlinked again quite happily: it gets another new group id and nothing
else changes. That is idempotent in outcome without being idempotent in the byte sense, so the
scenario asserts the _observable_ claim — a lone entry stays lone — rather than that the id is
unchanged, which it is not.

## Not applicable

- **conflict** — no state can make this impossible.
- **validation** — no body.
- **list**, **feature-gate**, **ratelimit**, **pii**, **locale** — as for the link endpoint.

## Scenarios

| #   | Given / When                                        | Then                                                                      | Class                  |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------- |
| S1  | One of two sisters unlinked                         | 200; its `translationGroupId` changed; the two are no longer in one group | `happy` · `round-trip` |
| S2  | `GET …/translations` on the other sister afterwards | it no longer lists the detached entry — both directions gone              | `round-trip`           |
| S3  | One of **three** sisters unlinked                   | 200; the remaining two are still a group of two                           | `happy` · `round-trip` |
| S4  | An already-singleton entry unlinked                 | 200; still a group of one; no other row touched                           | `happy`                |
| S5  | The returned entry body                             | the full entry DTO, with the new group id                                 | `round-trip`           |
| S6  | An unknown entry id, and a soft-deleted entry       | 404 `entry.not_found` both                                                | `notfound`             |
| S7  | No cookie, then a garbage token                     | 401 both; nothing moved                                                   | `unauth`               |
| S8  | An admin holding `media:manage` only                | 403; nothing moved                                                        | `forbidden`            |
| S9  | An audit row after an unlink                        | one `content.translation_unlinked` event naming the old and new group ids | `round-trip`           |
| S10 | The response body                                   | carries no `passwordHash`, `twoFactorSecret`, token or e-mail             | `pii`                  |
