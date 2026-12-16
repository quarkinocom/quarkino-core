---
id: POST /admin/history/{targetType}/{targetId}/restore
auth: admin
feature: "—"
permission: "—"
test: test/endpoint/admin/history-restore.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "A restore is a NEW change, never an edit of the record of one — and a field whose values were withheld cannot be restored, because there is nothing to put back."
---

# POST /admin/history/{targetType}/{targetId}/restore — scenarios

- **Auth:** admin · **Test:** `test/endpoint/admin/history-restore.test.ts`

Putting a recorded value back, on the models that declared themselves restorable.

> **On the gate.** Same dynamic gate as the read, plus the model having declared itself restorable. No static permission on the route.

## Scenarios

| #   | class      | expectation                                                                |
| --- | ---------- | -------------------------------------------------------------------------- |
| S1  | round-trip | puts the old value back on a restorable model                              |
| S2  | round-trip | records the restore as a NEW change and leaves the original standing (AC2) |
| S3  | round-trip | restores only the named field when one is named                            |
| S4  | forbidden  | refuses a restore on a model nobody declared restorable (AC3)              |
| S5  | happy      | every non-restorable model says why                                        |
| S6  | happy      | keeps content rollback with EntryVersion rather than duplicating it (AC5)  |
| S7  | forbidden  | refuses to restore a field whose values were withheld (AC4)                |
| S8  | forbidden  | refuses a caller without the target's capability                           |
| S9  | notfound   | answers 404 for a change that belongs to another record                    |

## The two properties that keep a restore honest

**It is a new change.** The original entry stands; the restore is recorded beside it. A restore that
rewrote history would make the audit trail describe a past that did not happen.

**A withheld field cannot be restored.** If the values were never recorded, there is nothing to put
back, and the refusal says so rather than writing a null over a real value.

Not every model is restorable, and the ones that are not say why in the registry — content rollback
belongs to `EntryVersion` rather than being duplicated here.
