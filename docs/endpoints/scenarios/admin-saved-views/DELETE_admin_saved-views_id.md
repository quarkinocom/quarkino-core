---
id: DELETE /admin/saved-views/{id}
auth: admin
feature: n/a
test: test/endpoint/admin/saved-views.test.ts
dependsOn:
  - POST /admin/saved-views/
settings: []
i18n: n/a
notes: "🔴 The same missing gate as the PATCH (#940), and here it removes a shared view other admins were using."
---

# DELETE /admin/saved-views/{id} — removing one

- **Auth:** admin (owner only) · **Feature:** none
- **Test:** `test/endpoint/admin/saved-views.test.ts`

## Every refusal is asserted with the row

S3, S4 and S5 each read the row back after the refusal. A forbidden delete that deleted anyway is the
failure this class exists to catch, and the status code alone cannot see it.

## 🔴 A shared view can be taken away by someone who cannot see the screen (#940)

`deleteSavedView` calls `requireOwnedView` and stops. The owner of an `ALL`-scoped view whose
resource capability was revoked can still delete it — and that view is one other admins were using,
so the loss is theirs rather than the deleter's.

Smaller than the default-setting case on the next endpoint, and the same fix.

## Scenarios

| #   | Class              | Expect                                                                                   |
| --- | ------------------ | ---------------------------------------------------------------------------------------- |
| S1  | happy · round-trip | 204 — the row is gone                                                                    |
| S2  | forbidden 🔴       | 204 — a shared view deleted after the capability is gone (#940)                          |
| S3  | notfound           | 404 — a stranger's PRIVATE view, and it survives                                         |
| S4  | forbidden          | 403 — a SHARED view not owned, and it survives                                           |
| S5  | unauth             | 401 — no cookie, and it survives                                                         |
| S6  | notfound           | 🔴 404 — a favourite whose report the owner can no longer run, and it survives (#406 R3) |
