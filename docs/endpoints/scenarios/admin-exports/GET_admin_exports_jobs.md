---
id: GET /admin/exports/jobs
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - POST /admin/exports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Reading somebody else's export history is reading what that person has taken out of the system — so a job is the requester's own."
---

# GET /admin/exports/jobs — scenarios

- **Auth:** admin · **Permission:** none beyond being an administrator; the narrowing is
  `requestedById`
- **Test:** `test/endpoint/admin/exports.test.ts`

## A job is the requester's own, and the reason is not privacy

An export history is a record of what somebody has taken out of the system. Reading a colleague's is
a supervisory power, and this endpoint is not where it lives — the quota read next door is, gated on
`supervision.list`. So this list narrows on `requestedById` unconditionally, and one operator's
history shows nothing of another's.

## 🔴 The second guard is keyed to the wrong permission — #990

The reach under `requestedById` is resolved as `orgScopeFor(actor.grants, "users.list")`. The quota
read in the same controller resolves `"supervision.list"`, which is the correct shape: the permission
names the power being exercised. Here it names the customer list.

It is harmless today for two reasons, and **both are accidents of other code**:

- `requestedById` is applied unconditionally in the repository, so the caller sees only their own
  rows whatever the reach says;
- no grant can carry a cross-organisation suffix at all (#989), so `orgScopeFor` answers `own_org`
  here whatever is passed to it.

Either accident going away makes the line load-bearing while keyed to the wrong resource, and neither
change would look wrong in review. S1 asserts the behaviour as it is — an operator holding only
`orders:manage`, with no users permission of any kind, reads their own history successfully — so the
day the assertion has to change, it changes deliberately.

## The pagination bound is the interesting half of the list class

`listExportJobsQuerySchema` carries `additionalProperties: false`, so an undeclared key is a 400 —
the first of the three querystring cases, unlike the catalogue next door which declares no
querystring at all. The bound that matters is `pageSize`: a job list is small per operator and large
per instance, and an unbounded page size is how a cheap read becomes an expensive one.

## Scenarios

| #   | Given / When                                                                            | Then                                                                                                                                                                                         | Class      |
| --- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 An operator holding only `orders:manage` requests an export, then reads the list     | 200 with their one job; the stored row's `requestedById` is theirs and its organisation is the acting one — the reach changed nothing, which is why the wrong permission is invisible (#990) | ownership  |
| S2  | Two operators, one of whom has requested an export; the other reads the list            | The other sees an empty list and `total` 0 — not a 403, which would confirm the first operator has a history                                                                                 | ownership  |
| S3  | A fresh operator reads the list                                                         | 200, `jobs` empty, `total` 0 — the empty set, asserted rather than assumed                                                                                                                   | list       |
| S4  | Three jobs, `?page=2&pageSize=2`                                                        | One row, `total` 3                                                                                                                                                                           | list       |
| S5  | `?pageSize=100000`                                                                      | 400 — an unbounded page size is not honoured                                                                                                                                                 | validation |
| S6  | `?status=BANANA`                                                                        | 400 — the status filter is an enum the schema declares                                                                                                                                       | validation |
| S7  | A queued export, then the list                                                          | The job appears with the key and format it was created with — the write read back through a different route                                                                                  | round-trip |
| S9  | Jobs made from a saved view and without one; then the view deleted, or no longer shared | `savedView` is `{id, name}` or null; then the id with a null name, here and on the single read (`test/integration/export-saved-view.test.ts`)                                                | happy      |
| S8  | No session; a signed-in customer                                                        | 401; 403                                                                                                                                                                                     | unauth     |
| S10 | an import applied all or nothing, previewed again, then applied best effort             | `applyMode` is `all_or_nothing`, null, `best_effort`, on the list and on the job                                                                                                             | happy      |

**Not applicable.** `notfound` — a collection, not an addressed row. `conflict` — a read.
`feature-gate` — not behind a flag. `locale` — no translatable content; the job carries an
`errorKey` the client localizes rather than a message. `pii` — the rows are the caller's own jobs and
carry no third party; the credential-shaped columns are covered on the status read, which is the
polled surface. `ratelimit` — not rate-limited.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
