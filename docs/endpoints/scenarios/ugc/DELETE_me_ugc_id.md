---
id: DELETE /me/ugc/{id}
auth: user
feature: "—"
test: test/endpoint/ugc/me-ugc.test.ts
dependsOn:
  - GET /me/ugc/
settings: []
i18n: n/a
notes: "A soft delete, and the author loses sight of it too — which is what makes the second call a 404 rather than a second 204."
---

# DELETE /me/ugc/{id} — scenarios

- **Auth:** user; somebody else's post reads as 404
- **Test:** `test/endpoint/ugc/me-ugc.test.ts`

## Soft, and one-way

`softDeleteUgcPost` writes `deletedAt`; the row stays, with its body, its moderation state and its
reports intact, because a deleted post is still evidence in an abuse investigation. What changes is
that every read loses it — the public listing, the thread it was replying in, and the author's own
list, since `findUgcPostForUser` filters on `deletedAt: null`.

That last one is why deletion is **not idempotent at the API**: the second call is a 404, not a
second 204. Both readings are defensible for a DELETE, so the scenario pins the one this code makes.

Deletion is allowed at **any** status, unlike an edit. That is the right asymmetry and it is worth
saying why: an edit after approval republishes text nobody moderated, while a withdrawal after
approval only removes something the author was entitled not to have said.

## Scenarios

| #   | Given / When                                           | Then                                                                             | Class      |
| --- | ------------------------------------------------------ | -------------------------------------------------------------------------------- | ---------- |
| S1  | The caller deletes their own pending post              | 204 with an empty body                                                           | happy      |
| S2  | 🔴 The row afterwards                                  | present, `deletedAt` set, body and status untouched — soft, not gone             | round-trip |
| S3  | A **different input**: an **approved** post is deleted | 204, and it leaves the public listing at once                                    | happy      |
| S4  | The same id deleted twice                              | 204 then 404 — the author cannot see it either                                   | conflict   |
| S5  | 🔴 Another account's post id (AC4)                     | 404; the other account's row still has `deletedAt: null` and its status          | ownership  |
| S6  | No credentials, then a garbage token                   | 401                                                                              | unauth     |
| S7  | An id that belongs to nothing                          | 404 in the standard envelope                                                     | notfound   |
| S8  | A deleted post that carried a reply                    | the reply's own row is untouched; only the deleted post leaves the public thread | round-trip |

**Not applicable:** `validation` — the only input is a path id. `forbidden` — ownership answers 404.
`list`, `locale`, `pii` (204 has no body), `feature-gate`, `ratelimit`.
