---
id: GET /admin/imports/jobs/{id}/records
auth: admin
feature: "—"
test: test/endpoint/admin/imports.test.ts
dependsOn:
  - POST /admin/imports/jobs/{id}/apply
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "Asked when something already looks wrong — a ledger that over-reports makes a clean import look destructive, and one that under-reports makes a destructive one look clean."
---

# GET /admin/imports/jobs/{id}/records — scenarios

- **Auth:** admin · **Permission:** none beyond the job being the caller's own
- **Test:** `test/endpoint/admin/imports.test.ts`

## Every other import surface is asked before or during; this one is asked afterwards

That is the whole scenario class. By the time somebody opens this list, something already looks
wrong, and the two ways it can mislead are opposite: a ledger that over-reports makes a clean import
look destructive and sends somebody hunting for damage that does not exist; one that under-reports
makes a destructive import look clean and stops the hunt before it starts.

## 🔴 A skipped row is absent, and the assertion needs both halves

A row the import **skipped** — matched a record already holding exactly these values — is not in the
ledger, because recording it would record an intent to change rather than a change. The consequence
is the one that matters: a re-upload of an unmodified file reads as _nothing happened_, which is the
truth, rather than as a second full rewrite.

S2 uploads and applies one file twice, and asserts the first ledger holds one row and the second
holds none. Both halves are needed: an empty second ledger on its own is also what a broken ledger
looks like. Making the engine record skips reddens it.

## 🔴 Create and update are distinguished because reversal differs

Undoing a create deletes a row. Undoing an update needs the old values, which only the change history
holds. A ledger that said "touched" for both would leave a reviewer unable to tell which question to
ask. Marking every row `CREATE` reddens S3.

## The causing line counts the header

`rowNumber` is the line of the operator's **file**, header included — so the first data row is line
2, which is the number they see when they open it in a spreadsheet. It is the only version of this
field usable without arithmetic, and once the upload is purged there is no other source for "which
line of my file did this".

## 🔴 The pagination is OFFSET, and the acceptance criterion asked for keyset

T30.111 AC4 asks for a keyset cursor, an opaque value, and no `total`, reasoning that an offset page
over a twenty-thousand-row ledger stops being answerable and that a `total` is a `count(*)` on every
page.

`import.schemas.ts:32-43` records the opposite decision **and its reasoning**: a keyset cursor was the
first draft and was withdrawn because no other endpoint in this API speaks that dialect, so it would
have been a second pagination contract — one clients must learn, and one the #531 list contract and
its meta-test do not describe. The cost is called honest and bounded.

The code is the later decision and the criterion was not amended. Asserting the criterion would fail
against a choice somebody made on purpose; asserting nothing would leave the divergence to be
rediscovered by whoever reads the AC next. So S4 pins the contract this endpoint actually has —
offset pages, a `total`, and a `pageSize` bound that refuses rather than clamps — and the criterion is
answered on the issue.

## Scenarios

| #   | Given / When                                                               | Then                                                                                                                                    | Class      |
| --- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A two-row file is uploaded, previewed and applied; the ledger is read      | Two records, both `CREATE`, both `Redirect`, on lines 2 and 3 of the file                                                               | happy      |
| S2  | 🔴 The same unmodified file applied a second time                          | The first job's ledger holds one row; the second's is empty; the apply reports one skip and the table still holds one row               | happy      |
| S3  | 🔴 A second file changing the target of the same source path               | One record, marked `UPDATE`, and the row carries the new target                                                                         | happy      |
| S4  | 🔴 A three-row import paged `?page=1&pageSize=2` then `?page=2&pageSize=2` | Two rows then one, `total` 3 on both, no id repeated; `?pageSize=100000` is refused rather than clamped. Offset, not keyset — see above | list       |
| S5  | Another operator's job id                                                  | 404, not an empty page — an empty page tells the caller the id was real                                                                 | ownership  |
| S6  | An id that never existed                                                   | 404                                                                                                                                     | notfound   |
| S7  | A querystring parameter the route does not declare                         | 400                                                                                                                                     | validation |
| S8  | No session                                                                 | 401                                                                                                                                     | unauth     |

**Not applicable.** `round-trip` — a read; it is the read half of the apply's round trip.
`conflict` — no write. `forbidden` — a job that is not yours is S5's 404. `feature-gate` — not
behind a flag. `locale` — the ledger carries model names and ids. `pii` — the ledger holds a model
name and a record id and no line of the uploaded file, which is also why it outlives the seven-day
purge of the row errors beside it (`import-ledger.test.ts` → **"is classified retained, unlike the row errors beside it"**). `ratelimit` — not metered.

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
