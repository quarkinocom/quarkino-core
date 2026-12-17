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

| #   | class         | expectation                                                                                                                      |
| --- | ------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| S1  | round-trip    | puts the old value back on a restorable model                                                                                    |
| S2  | round-trip    | records the restore as a NEW change and leaves the original standing (AC2)                                                       |
| S3  | round-trip    | restores only the named field when one is named                                                                                  |
| S4  | forbidden     | refuses a restore on a model nobody declared restorable (AC3)                                                                    |
| S5  | happy         | every non-restorable model says why                                                                                              |
| S6  | happy         | keeps content rollback with EntryVersion rather than duplicating it (AC5)                                                        |
| S7  | forbidden     | refuses to restore a field whose values were withheld (AC4)                                                                      |
| S8  | forbidden     | refuses a caller without the target's capability                                                                                 |
| S9  | notfound      | answers 404 for a change that belongs to another record                                                                          |
| S10 | 🔴 forbidden  | F-035: an operator the settings screen refuses a group cannot restore into it                                                    |
| S11 | 🔴 conflict   | F-035: restoring `isPublic` does not publish a secret again (409 `history.value_no_longer_valid`)                                |
| S12 | 🔴 round-trip | F-035: a value is read back by the setting's type, so a text "5" stays text                                                      |
| S13 | 🔴 forbidden  | F-035: an operator acting in an organisation cannot restore the instance's value (403 `history.restore_belongs_to_the_instance`) |
| S14 | 🔴 conflict   | F-036: a value the history cut short is not written back (409 `history.value_truncated`)                                         |
| S15 | 🔴 conflict   | F-036: the batch of a creation has no earlier value (409 `history.creation_not_restorable`)                                      |
| S16 | 🔴 happy      | F-038: a secret's value is recorded as changed, without values                                                                   |
| S17 | 🔴 conflict   | F-038: a row written before is refused (409 `history.values_not_recorded`), and scrubbed by the upgrade                          |

## The two properties that keep a restore honest

**It is a new change.** The original entry stands; the restore is recorded beside it. A restore that
rewrote history would make the audit trail describe a past that did not happen.

**A withheld field cannot be restored.** If the values were never recorded, there is nothing to put
back, and the refusal says so rather than writing a null over a real value.

Not every model is restorable, and the ones that are not say why in the registry — content rollback
belongs to `EntryVersion` rather than being duplicated here.

## A restore is an edit (F-035, F-036, F-038)

A restore goes through the settings service, so it is asked what an edit is asked: the group's own
right (for the group the setting is in and the one it goes back to), whether the key may be
published, and the value's rules against the type and config the setting has now. A recorded value
the setting refuses today is a conflict with what the setting has become: 409
`history.value_no_longer_valid`. The history renders every value as text, so each one is read back by
the setting's type. It writes the instance's row only; from inside an organisation it is refused.

It does not write back what the history does not hold whole: a value cut at the history's cap, or
the batch of a creation, whose "before" is nothing. A secret setting's value is not recorded at all,
and a row recorded before that is refused, then scrubbed by `npm run data:upgrade`.
