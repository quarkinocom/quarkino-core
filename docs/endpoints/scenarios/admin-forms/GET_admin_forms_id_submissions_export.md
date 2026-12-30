---
id: GET /admin/forms/{id}/submissions/export
auth: admin
feature: forms
test: test/endpoint/admin/forms.test.ts
dependsOn:
  - POST /admin/forms/
  - POST /forms/{slug}/submissions
settings: []
i18n: n/a
notes: "🔴 Declares forms.view and is gated by submissions.export; the tier without personal_data:export gets a 400, not the impersonal file (#848). Columns come from the CURRENT form (#849)."
---

# GET /admin/forms/{id}/submissions/export — the submissions file

- **Auth:** admin — **declared** `forms.view`, **enforced** `submissions.export` (see below) ·
  **Feature:** `forms`
- **Test:** `test/endpoint/admin/forms.test.ts`

## The one endpoint on this surface that hands customer PII to a browser

Names, email addresses, phone numbers and every answer, as a file, in one request. Everything below
follows from that.

The file format itself is not re-tested here. `test/integration/submissions-export-migration.test.ts`
pins it byte for byte against a fixture captured **before** the migration onto the export engine,
including the formula neutralisation on cells beginning `= + - @`, the `"; "` join for a multi-value
answer, the contact columns first and the fields in `sortOrder`, and an unanswered field as an empty
cell rather than a missing column. That is stronger than anything written here would be, and
duplicating it would produce two tests of one rule.

What this document covers is the transport, the authorisation, and the two things the byte-identity
fixture cannot see because it holds the form still.

## 🔴 The declared permission is not the one that decides

The route is registered with `can_view`, so `x-permission` is `forms.view`, the OpenAPI document
says `forms.view`, and `docs/endpoints/INVENTORY.md` names `forms.view`. An operator granted exactly
that gets a **403**: the real gate is `permission: "submissions.export"` on the exporter definition,
checked inside `requestExport`.

This is the failure `x-permission` was added to prevent — M30 T30.2's own words: "a matrix that does
not name the permission produces a test that grants the wrong thing and passes for the wrong
reason." S3 asserts it.

## 🔴 The tier without `personal_data:export` is refused, not narrowed

The controller's comment is explicit about the intent:

> An operator without the personal capability gets the **impersonal set rather than a refusal** —
> this URL has always simply returned a file.

What arrives is:

```
400 BAD_REQUEST  "This export carries no personal columns, so it takes no reason."
```

The controller supplies `reason: LEGACY_ENDPOINT_REASON` unconditionally, and
`resolveExportReason` in `services/export/gate.ts` refuses a reason supplied where none is required
— deliberately, because "a field that is sometimes recorded and sometimes silently dropped is a
field nobody can rely on afterwards". Both halves are right alone and contradict each other in
combination.

Measured, not inferred: removing that one refusal makes the request return **200 with the impersonal
file**. So the column narrowing works and the reason interlock is the whole defect. Filed as
**#848**; S4 asserts the 400, S5 is the impersonal file and is skipped.

🔴 **How this was almost mis-measured.** `asAdmin(app, caps)` resolves to the least-privileged
_system_ role granting `caps`, and that role held `personal_data:export` as well — so the first run
compared two "tiers" that were the same actor and produced identical files, which reads exactly like
"the personal-column gate does nothing". Every tier in the test file is built with
`asAdminWithCapability`, which mints a role holding exactly what is listed. A capability boundary
cannot be measured with an actor resolver that rounds up.

## 🔴 The columns are the form as it is now, not the form that was filled in

`dynamicColumns` resolves the column set from the form's **current** fields; each cell is then looked
up by key out of the submission's frozen `valuesJson`. So a key in the snapshot with no matching
current field has nowhere to go.

Remove a field, and every historical answer to it vanishes from every later file while staying in
the row. Rename a field, and the header for a submission captured under the old label is rewritten.
Filed as **#849**. S6 asserts both halves and then re-reads the row to show the answer is still
there, which is what makes the loss silent; S7 is the union behaviour and is skipped.

This is the half of acceptance criterion 4 that fails. The other half — that the stored snapshot is
untouched by a field change — holds, and is asserted on the PATCH document. A bundle that tested only
the storage layer would have reported this endpoint clean.

## It IS narrowed by organisation, which is the contrast that matters

`formFieldColumns` resolves the form with `{ id: formId, ...scope.where }` and explains why in its
own comment: without it, naming another organisation's form id would disclose its field **labels**,
a header row describing a form the caller cannot see, even though none of its submissions could ever
reach the file.

That contrast is the argument on **#846**: not that scoping is hard on this model, but that three
admin callers of `findFormById` never applied it. S14 asserts only the export's half — a 404 and not
one of B's leads in the body. The CRUD half is deliberately left out: it is a 200 today and a 404
once the fix lands, so asserting it here would pin the defect. `GET /admin/forms/{id}` S9 carries it,
skipped, against the new contract.

## 🔴 A 202 is "still running", and nothing else (#1143)

The export runs as a job and the URL waits briefly for it. Everything that was not a file used to
answer 202 with the job handle: a job still running, and a job that had already failed or been
cancelled. 202 is true only of the first. The other two are finished, and a caller sent to poll
for them polls for a file that will never exist. #1134's benchmark met it: twenty 202s from an
export that failed every time, counted as successes. The 202 was not declared either, so a
generated client had no type for it.

Now a failed job answers **500** naming the job (`JobFailedError`, `details.jobId`): the engine
failed on the instance's own data, and nobody at the request can fix it. A cancelled one answers
**409**. Only a job still running answers **202**, and it is declared. The report's `format=csv`
branch shares the answer (`refuseUnproducedJob`, `src/services/export/inline-wait.ts`).

## Transport

`text/csv; charset=utf-8`, `content-disposition: attachment`, and a UTF-8 BOM as the first three
bytes — a deliberate deviation from the pre-migration file, because without it Excel on Windows read
every non-ASCII name in the system code page. S2 also asserts the negative half of the bundle's
second acceptance criterion: the submission id, the form id and the organisation id are all on the
row and none of them may be in the file.

The handler runs the export inline and can answer **202** with a job handle when it does not settle
in time. That status is not in the route's declared response set, which lists only 200, 401, 403 and 404. Not filed separately — it is the same shape as the undeclared 422 in #824 and belongs with
whichever sweep answers that one.

## Not applicable

`round-trip` — a read; the export job's own record is asserted by the migration test. `conflict` —
no unique-keyed write. `ownership` — the axis is the organisation. `list` — a file, not a paginated
collection. `locale` — the headers are the form's own labels. `ratelimit` — none on the route,
though the cost of the endpoint is an argument for one.

| #   | Given / When                                                                              | Then                                                                                                                                     | Class        |
| --- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | A form with one submission, caller holds all three capabilities                           | 200; `text/csv; charset=utf-8`, an `attachment` disposition, and a UTF-8 BOM                                                             | happy        |
| S2  | A form with two fields and one submission                                                 | 200; header is the contact columns then the fields, the answers are present, and no submission, form or organisation id appears anywhere | happy        |
| S3  | Caller holds exactly `forms:manage`, the permission the route DECLARES                    | 403 `FORBIDDEN` (#848)                                                                                                                   | forbidden    |
| S4  | Caller holds `forms:manage` + `submissions:manage`, not `personal_data:export`            | 400 naming "no personal columns" (#848)                                                                                                  | forbidden    |
| S5  | The same caller                                                                           | 200 with an impersonal file and no address in it — **skipped, blocked on #848**                                                          | forbidden    |
| S6  | A field is removed and another relabelled after a submission                              | the answer leaves the file, the header is relabelled, and the row still holds the answer (#849)                                          | happy        |
| S7  | The same request                                                                          | the removed field's answers still export — **skipped, blocked on #849**                                                                  | happy        |
| S8  | A published form with no submissions                                                      | 200; one header line and no rows                                                                                                         | happy        |
| S9  | A form id matching nothing, caller may export                                             | 404 `NOT_FOUND`                                                                                                                          | notfound     |
| S10 | No credentials, then a garbage token                                                      | 401 for both                                                                                                                             | unauth       |
| S11 | An admin with no forms capability at all                                                  | 403 `FORBIDDEN`                                                                                                                          | forbidden    |
| S12 | That admin asks for a form that exists and one that does not                              | both 403, and equal — no id oracle                                                                                                       | forbidden    |
| S13 | `forms` disabled                                                                          | 404 `NOT_FOUND`                                                                                                                          | feature-gate |
| S14 | An admin acting in A exports B's form                                                     | 404, and no lead of B's anywhere in the body                                                                                             | forbidden    |
| S15 | 🔴 A worker claimed the job, so the wait ends with it still running                       | 202 with `{ job: { id, status, progress } }`, and the route declares the 202 (#1143)                                                     | happy        |
| S16 | 🔴 A stored answer the exporter cannot read, so the job FAILS                             | 500 `INTERNAL_SERVER_ERROR` naming the job in `details.jobId`, not a 202 (#1143)                                                         | error        |
| S17 | The job was cancelled before the inline run could claim it                                | 409 `CONFLICT` naming the job (#1143)                                                                                                    | conflict     |
| S18 | 🔴 The audit row of the collection cannot be written, with personal columns, then without | 503 `transfer.download_not_recorded` and no file; 200                                                                                    | transition   |
