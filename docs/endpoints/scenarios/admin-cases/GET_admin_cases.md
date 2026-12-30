---
id: GET /admin/cases/
auth: admin
feature: cases
test: test/endpoint/admin/cases-and-documents.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The staff queue. Behind the `cases` feature flag, which 404s ahead of auth. Rows carry the owner's e-mail by design — this is the one admin list where identifying a customer IS the feature."
---

# GET /admin/cases/ — scenarios

**Labels (F-230).** `?label=<key>` keeps only the records carrying that label, inside what the operator could already see; a label that does not exist matches nothing, and one kept for other operators narrows as any other does (#356).

- **Auth:** admin · **Permission:** `cases.list` · **Feature:** `cases`
- **Test:** `test/endpoint/admin/cases-and-documents.test.ts`

## The one admin list where a customer's identity is the payload

Most of this programme's `pii` scenarios assert that a user's e-mail does **not** appear. Here it must:
a case queue whose rows did not say whose case it is would be unusable, and `ownerEmail` is in the
response by design.

So the `pii` class does not disappear — it changes shape. What must not appear is credential material:
`passwordHash`, `twoFactorSecret`, recovery codes, a raw token. S6 asserts that boundary rather than
the usual "no e-mail" one, and says so, because a reviewer reading a passing `expectNoPii` on a case
list should know it was a deliberate line rather than a helper that happened to allow it.

The stricter guard is the capability: `cases.list` is what stands between an editor and every
customer's name in the instance. `test/integration/admin-cases.test.ts` owns the broad
_"denies a non-`cases:manage` admin everywhere"_ sweep; this document asserts this endpoint's own.

## The filters are the queue

`status`, `typeKey`, `assignedToId` and an owner filter. `assignedToId` is what makes a personal queue
— an officer asking for their own work — and it is the one whose failure mode is silent: a filter that
widened when its argument was unrecognised would show an officer the whole instance and look like a
busy day.

## Not applicable

- **round-trip**, **conflict**, **validation** beyond the query — a read.
- **ownership** — every case admin sees every case; there is no per-actor scoping today, which is
  exactly what makes #946 a latent problem rather than a present one.
- **ratelimit**, **locale** — no limiter, nothing translatable.

## Scenarios

| #   | Given / When                                                                         | Then                                                                                  | Class                    |
| --- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- | ------------------------ |
| S1  | Two cases of two customers                                                           | 200; both rows, each naming its owner and its type                                    | `happy` · `list`         |
| S2  | `?assignedToId=<officer>` after one is assigned                                      | exactly that one; the other officer's filter returns none                             | `list`                   |
| S3  | `?status=` and an unknown value                                                      | the filtered set, and an unknown value narrows rather than widens                     | `list`                   |
| S4  | An instance with no cases                                                            | `200 {items: [], total: 0}` — not a 404                                               | `list`                   |
| S5  | Paging bounds                                                                        | `total` is the filtered count, not the instance's                                     | `list`                   |
| S6  | 🔒 The body                                                                          | carries `ownerEmail` **by design**, and no `passwordHash`, `twoFactorSecret` or token | `pii`                    |
| S7  | The `cases` feature disabled                                                         | 404, to a guest and to an admin alike                                                 | `feature-gate`           |
| S8  | No cookie, then a garbage token                                                      | 401 both                                                                              | `unauth`                 |
| S9  | An admin holding `content:manage` only                                               | 403                                                                                   | `forbidden`              |
| S10 | A type that names a form, one that names none, one that names another organisation's | `form` is its `id`, `slug` and `title`; null; null                                    | `happy` · 🔒 `ownership` |
