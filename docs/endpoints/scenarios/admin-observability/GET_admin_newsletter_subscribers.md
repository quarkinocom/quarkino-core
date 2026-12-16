---
id: GET /admin/newsletter/subscribers
auth: admin
feature: newsletter
test: test/endpoint/admin/newsletter.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "Covered in depth by T7.5. This adds the intake round-trip — a subscriber taken in by the public route appears here."
---

# GET /admin/newsletter/subscribers — the list

- **Auth:** admin (`newsletter.list` ← `newsletter:manage`) · **Feature:** `newsletter`
- **Test:** `test/endpoint/admin/newsletter.test.ts`

## Already covered elsewhere

`test/integration/admin-newsletter.test.ts` (T7.5) proves the 401/403 guard, filtering by source and
consent status, pagination, that a token hash never appears in a page, and the empty page for a
filter matching nothing. Referenced.

## What is added

The round-trip across the two halves of the feature: a row created by the public intake is visible
to the operator, with its total. The two are separate code paths and nothing else asserts they meet.

## Scenarios

| #   | Class              | Expect                                     |
| --- | ------------------ | ------------------------------------------ |
| S1  | happy · round-trip | 200 — a subscriber appears with the total  |
| S2  | forbidden          | 403 — an admin without `newsletter:manage` |
| S3  | unauth             | 401 — no cookie                            |
