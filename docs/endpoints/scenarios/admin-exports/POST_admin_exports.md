---
id: POST /admin/exports/
auth: admin
feature: "—"
test: test/endpoint/admin/exports.test.ts
dependsOn:
  - GET /admin/exports/
  - POST /admin/auth/login
settings: []
i18n: n/a
notes: "The largest thing this system can be made to hand out in one action, and every interesting failure is silent."
---

# POST /admin/exports/ — scenarios

- **Auth:** admin · **Permission:** the exporter's own, plus `users.personal.export` (from
  `personal_data:export`) for a person's columns
- **Test:** `test/endpoint/admin/exports.test.ts`

## 202, always, and why the row count is the assertion

Every export is a job, including a small one: the synchronous path this replaced had no bound and
stopped working silently once a dataset outgrew the request timeout. So this endpoint answers 202 and
the file arrives later, which means **the thing worth asserting is not in the response**.

An over-broad export is entirely correct-looking row by row. Every value is real, every column is the
one asked for, and nothing about the file says it contains another tenant's rows. Only the **count**
is wrong. That is why the acceptance criterion asks for a count and not for content sampling, and why
S7 asserts a number twice rather than inspecting a single file closely.

## 🔴 The row-count scenario needs a source that honours the scope

The engine suite registers its own exporter against the live registry, which is the right way to test
the runner — but its source is a synthetic in-memory array whose `page()` ignores the resolved
predicate entirely. Its row count is therefore the same under every scope there is, so it cannot
witness the narrowing no matter what it asserts about the number.

`commerce.orders` is the vehicle here because `Order` is organisation-scoped in `scoped-tables.ts`,
so the gate's predicate reaches a real `where` in a real query. Removing the organisation predicate
from `resolveExportScope` reddens S7 and nothing else in this file.

S7 also carries its **control**, and it is not decoration. "Three rows" is satisfied by an exporter
that is simply broken and always returns three. So the same operator runs the same export a second
time with the other organisation's rows moved into reach, and the count follows to five. One run
proves a number; two runs prove the number came from the scope.

## 🔴 The scope suffixes are not grantable, so AC2 has no witness on the wire

The gate resolves `definition.scope.listPermission` rather than the export permission, so the rows
are the ones the caller could have **listed**. `gate.test.ts` proves that over the predicate, with
grants written by hand: **"narrows an :own grant to the operator's own rows, over the declared owner
column"**, **"narrows an ORGANISATION-scoped model to the acting organisation"**, and **"refuses a
caller with no list scope at all, rather than serving a header row"**. Named by title rather than by
path, so an orphaned credit is one grep away.

It cannot be proved from here, and the reason is structural rather than an omission:

- `expandAlias` emits bare `resource.action` strings — grep the file for `:own` or `:all_orgs` and
  there are none;
- `role_capabilities` stores a **capability**, not a permission, so there is no column a suffix could
  be written into;
- nothing else writes `actor.grants`. `permissionsForCapabilities` is the only producer on this path.

So every caller who arrives over HTTP holds `all` / `own_org`. The `users.list:own` operator the
acceptance criterion describes cannot be created, the record-level half of the row-count criterion
has no vehicle either — exactly one exporter in the system declares an owner column — and the
separation between the list permission and the export one has no end-to-end witness.

Two test comments already say this is a limitation "until T33.2c". **T33.2c is closed (#136).**
S8 asserts the fact directly over the whole capability catalogue, so that the day it stops being true
the test says so rather than the gap being rediscovered. Filed as #989.

## The personal-column decisions, which are asymmetric on purpose

- An **explicit** request naming a person's column without the capability is **refused**, and no job
  row is written. The silent-drop version is the dangerous one: the operator believes they exported
  addresses, they did not, and they act on incomplete data. S3 asserts the refusal _and_ the absence
  of the row, because a job that was queued and later produced a short file is the same failure with
  a delay.
- The **default** — no `columns` at all — is not a request for them. It yields the impersonal set for
  an operator without the capability, so the ordinary export keeps working for the majority. S5.
- For a **holder**, the default includes them, so the default is the case that needs a reason. S6
  records the consequence: an operator who has just been granted the capability finds an export
  request with an unchanged body starts answering 400. The message is right and the change is real.
- A reason where none is required is **refused**, not stored and ignored. A field that is sometimes
  recorded and sometimes silently dropped is a field nobody can rely on afterwards. S9.

## Scenarios

| #   | Given / When                                                                                                                                     | Then                                                                                                                                                                                                                                                                       | Class      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | A holder of `orders:manage` requests `commerce.orders`, and separately `catalog.prices`                                                          | 202 for both, each job QUEUED and carrying the key it was asked for — two different inputs, not one golden case                                                                                                                                                            | happy      |
| S2  | No `definitionKey`; a format this build cannot write; an empty `columns` array; a field the body does not declare                                | 400 `REQUEST_VALIDATION` naming the offending field                                                                                                                                                                                                                        | validation |
| S3  | 🔴 An operator without `personal_data:export` names a personal column explicitly                                                                 | 403, and `transfer_jobs` is empty — refused, never dropped                                                                                                                                                                                                                 | forbidden  |
| S4  | A holder names the same column with a reason                                                                                                     | 202; the stored row's `columnKeys` is exactly the named list, `includesPersonal` is true and `reason` is the trimmed text — read back from the row, not from the response                                                                                                  | round-trip |
| S5  | 🔴 An operator without the capability omits `columns`                                                                                            | 202; the stored column list is non-empty and contains none of the personal columns; `includesPersonal` false, `reason` null                                                                                                                                                | round-trip |
| S6  | A **holder** omits `columns` and states no reason                                                                                                | 400, and no job row; with a reason, 202 and `includesPersonal` true                                                                                                                                                                                                        | validation |
| S7  | 🔴 Three paid orders in the acting organisation and two in another; the export runs                                                              | `rowCount` is 3 while the instance holds 5; moving the other two into reach and re-running gives 5                                                                                                                                                                         | happy      |
| S8  | 🔴 Every capability in the catalogue is expanded                                                                                                 | Not one yields a permission carrying `:own`, `:all`, or `:all_orgs`, and a real operator's resolved grants carry none — so the scoped readings the gate resolves cannot be held by anybody (#989)                                                                          | ownership  |
| S9  | A reason is supplied for an export with no personal columns                                                                                      | 400, and no job row                                                                                                                                                                                                                                                        | validation |
| S10 | An unknown exporter key                                                                                                                          | 404, without confirming which keys exist                                                                                                                                                                                                                                   | notfound   |
| S11 | An exporter the caller may not run, beside one that does not exist                                                                               | **404 to both, byte-identical** — `exporterCatalog` filters by grants, so a distinguishable refusal here would recover the withheld set one key at a time (#1004's rule). A permitted operator still gets 202                                                              | notfound   |
| S12 | No session; a signed-in customer                                                                                                                 | 401; 403                                                                                                                                                                                                                                                                   | unauth     |
| S13 | 🔒 `inventory.stock_movements` requested by an operator without `inventory_cost.view` — first with no column list, then naming `unitCost` (#758) | 202, and the file has no cost column; then **403** naming `unitCost` — refused, never narrowed to a file without it. Asserted in `test/integration/import-stock-movements.test.ts`                                                                                         | forbidden  |
| S14 | 🔴 `catalog.prices` is exported and imported back where two entries share a slug (F-194)                                                         | The file carries `typeKey` and `locale` beside the reference; the unmodified file re-imports as no change; a file naming only the slug is a row error `transfer.import.price.ambiguous_reference` and prices nothing. Asserted in `test/integration/import-prices.test.ts` | round-trip |
| L3  | 🔴 A missing filter and a wrong one, read in `fa` and `en` (in `test/endpoint/admin/transfer-labels.test.ts`)                                    | 400, the filter named by its label, its key in `details.filter`                                                                                                                                                                                                            | locale     |

## 🔴 The refusal moved from 403 to 404, in wave 4

This row used to read _"403 — the list and the run answer the same question, so a key absent from the
catalogue is a refusal rather than an empty file"_, and the first half of that sentence is the
objection to the second. `exporterCatalog` publishes only what the caller's grants cover, so the set
they may not run is withheld there — and a 403 handed it back, one key per request.

Two of `assertMayExport`'s three callers had already worked around this locally: the export-schedule
read catches the refusal and rethrows its own 404 _"so the surface does not confirm what the
catalogue withheld"_, and `requireVisibleExporter` in `presets.ts` throws the 404 directly. Only the
path an operator can actually probe still answered 403. Found by
`test/endpoint/_meta/catalogue-refusals.test.ts`, not by an issue.

**Not applicable.** `conflict` — an export is an event, not a uniquely-keyed row; two identical
requests are two disclosures and both are recorded, which is the intended behaviour rather than a
double-submit to reject. `feature-gate` — not behind a flag. `locale` — the request carries no
translatable content and the response is a job. `list` — a create. `ratelimit` — not rate-limited;
the control on volume is the quota read and the audit entry, and the ceiling is deliberately soft.
`pii` — covered where it can actually fail, on the status read and the audit (see
`GET /admin/exports/jobs/{id}`).

## The prices export names the type and the language (F-194)

A slug is unique per (type, language), so the reference alone could name a sister in another
language or an entry of another type, and the importer priced whichever it found first. The
`catalog.prices` export now carries `typeKey` and `locale`; the import finds the entry by slug and,
when given, those two. A file exported before they existed still imports while its reference names
one entry (the preview lists the two as missing optional columns).

## Perf

`pending`. Benchmarking is serial and belongs to the coordinator.
