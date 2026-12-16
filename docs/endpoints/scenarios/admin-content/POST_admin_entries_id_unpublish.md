---
id: POST /admin/entries/{id}/unpublish
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - POST /admin/entries/{id}/publish
  - GET /content/{typeKey}/{slug}
settings: []
i18n: error messages only
notes: "Back to DRAFT, and the public URL 404s immediately — asserted through the public route, not the admin one."
perf:
  notBenchable: "idempotent state transition — every request after the first measures the no-op"
---

# POST /admin/entries/{id}/unpublish — scenarios

- **Auth:** admin · **Permission:** `content.*.publish`
- **Depends on:** `POST /admin/entries/{id}/publish`, `GET /content/{typeKey}/{slug}`
- **Test:** `test/endpoint/admin/entries.test.ts`

## Taking something down is the half that has to be immediate

Publishing late is an inconvenience. Un-publishing late is the failure mode that matters — the reason
somebody presses this is usually that the page should not be readable _now_. So the scenario that
counts is the public 404 immediately after the 200, with no cache step in between, and that is what
S1 asserts.

It is the exact mirror of the publish document and shares its reasoning: an admin 200 says a column
moved, and the claim being made is about what a visitor sees.

## Not a delete, and the difference is the slug

Unpublishing returns the entry to `DRAFT`. The row keeps its `slug`, its `urlEncode` and its data, and
publishing again restores the same URL. That is what makes it the right answer to "take this down for
now" where `DELETE` is not — a soft-deleted entry keeps its slug too, but can never give it back
(**#858**).

The two endpoints are a pair an operator will choose between under time pressure, so S5 asserts the
round trip explicitly: unpublish, publish again, same URL, 200.

## Lenses

- **customer** — claimed a reader with the URL already open should stop being served it. Asserted as
  S1's public 404; anything beyond that is caching, which is not this endpoint's.
- **operator** — claimed there should be a way back. There is, and S5 asserts it.
- **ux** — claimed an operator under pressure will reach for `DELETE` instead. That is the argument
  for the pairing prose above, not for a scenario here.
- **super-admin / ui** — dismissed.

| #   | Given / When                                                | Then                                                                | Class              |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------- | ------------------ |
| S1  | 🔴 a PUBLISHED entry readable at its public URL             | 200 with `status: DRAFT`; the **public URL 404s immediately after** | happy + round-trip |
| S2  | a second published entry — a different subject              | 200; the first entry's state is untouched                           | happy + round-trip |
| S3  | unpublish the same entry twice                              | 200 both times; the row is unchanged by the second                  | conflict           |
| S4  | unpublish an entry that was never published                 | 200 and it stays a DRAFT — not a 409                                | conflict           |
| S5  | 🔴 unpublish, then publish again                            | the same public URL serves 200 again — the slug was never given up  | round-trip         |
| S6  | an id that does not exist; then a soft-deleted entry        | 404 `NOT_FOUND` both times                                          | notfound           |
| S7  | no cookie; then a garbage token                             | 401 both times, and the entry is **still published** afterwards     | unauth             |
| S8  | an admin holding `media:manage` instead of `content:manage` | 403, and the entry is still published                               | forbidden          |

**Not applicable:** `validation` (no body, no query), `list`, `ownership` (org-scoped, covered by
`entry-scope.test.ts`), `feature-gate` (unflagged), `locale`, `pii`, `ratelimit` (admin default only).
