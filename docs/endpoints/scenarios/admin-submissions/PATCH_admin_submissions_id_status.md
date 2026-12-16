---
id: PATCH /admin/submissions/{id}/status
auth: admin
feature: forms
test: test/endpoint/admin/submissions.test.ts
dependsOn:
  - GET /admin/submissions/{id}
settings: []
i18n: n/a
notes: "🔴 The audit records the destination status and not the origin (#907), so a re-open and a close are indistinguishable in the log."
---

# PATCH /admin/submissions/{id}/status — the lead pipeline

- **Auth:** admin (`submissions.process` ← `submissions:manage`) · **Feature:** `forms`
- **Test:** `test/endpoint/admin/submissions.test.ts`

## The pipeline is deliberately not a pipeline

Any of `NEW`, `IN_PROGRESS`, `CLOSED` and `ARCHIVED` is reachable from any other. The service says
so: "ops can re-open a CLOSED lead or archive a NEW one". That is a reasonable product decision —
lead handling is not a workflow with gates — and S2 asserts the re-open explicitly, so that adding a
restriction later is a decision somebody makes rather than a drift nobody notices.

It is also what makes the audit the load-bearing part of this endpoint. When every transition is
legal, the log is the only thing that can answer "who moved this, and which way".

## 🔴 And the log answers half of that

The audit row is written with `metadata: { status }` — the destination only. Measured: a lead
re-opened `CLOSED → NEW` and a lead closed `NEW → CLOSED` leave rows whose metadata keys are
`["status"]`, where neither row mentions the status it came from. The direction of travel is
unrecoverable from the log alone.

The ordinary ops question this makes unanswerable: _was this lead archived without ever being worked,
or archived after being closed properly?_ Both are `{ status: "ARCHIVED" }`.

The precedent for the fix is one bundle away — `upload-policies` stores a before/after pair and its
test says why by name, "records a **LOOSENED** limit as a before/after pair, not merely as an edit".
Filed as **#907**. S4 asserts the current shape, so the day the metadata gains a `from` that test
goes red and is the reminder.

**AC 2's own requirement holds**: the event exists and names the acting admin, the action and the
target (S3). #907 is about what the event says, not whether there is one.

## One caveat on how much the log can be relied on

`recordAudit` swallows a write failure and logs a warning. That is defensible — an audit failure
should not fail an operator's action — but it means the guarantee is "an event is attempted", not
"an event is written". It matters more here than elsewhere because this audit row is the **only**
record that a transition happened: nothing on `FormSubmission` itself records who moved it, or when.
Noted on #907 rather than filed separately.

## The refusals write nothing

S5 and S7 assert the audit table is **empty** for the target after a rejected request. A validation
failure or a 403 that still left a row would put an act in the log that never happened, which is a
worse defect than the missing origin.

## Not applicable

`conflict` — no unique-keyed write. `ownership` — the axis is the organisation. `list` — not a
collection. `locale` — the statuses are an enum, not copy. `ratelimit` — none on the route.

| #   | Given / When                                                             | Then                                                                                    | Class                |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------- |
| S1  | Each of `IN_PROGRESS`, `CLOSED`, `ARCHIVED` in turn on a read submission | 200 each time; the status persists and `isRead` is untouched                            | happy · round-trip   |
| S2  | `CLOSED → NEW`                                                           | 200; the lead re-opens — every stage is reachable from every other                      | happy · round-trip   |
| S3  | Any accepted change                                                      | an `AuditLog` row with the acting admin's id, the submission target and the new status  | round-trip           |
| S4  | A re-open and a close, side by side                                      | both rows' metadata is `{ status }` only; neither names where the lead came from (#907) | round-trip           |
| S5  | `status: "MAYBE"`                                                        | 400 naming `status`; the row does not move and no audit row is written                  | validation           |
| S6  | An id matching nothing, then another organisation's submission           | 404 for both, and the foreign row does not move                                         | notfound · forbidden |
| S7  | No credentials, then an admin without the capability                     | 401 then 403; the row does not move and no audit row is written                         | unauth · forbidden   |
