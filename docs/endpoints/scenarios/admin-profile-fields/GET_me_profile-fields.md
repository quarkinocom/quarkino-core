---
id: GET /me/profile-fields
auth: user
feature: "—"
permission: "— (any session)"
test: test/endpoint/admin/profile-field-endpoints.test.ts
dependsOn:
  - POST /admin/profile-fields/
settings: []
i18n: per-locale
notes: "The reader's side of the retirement rule: a deactivated field leaves the question set while the answer already given survives untouched."
---

# GET /me/profile-fields — scenarios

- **Auth:** any signed-in account · **Test:** `test/endpoint/admin/profile-field-endpoints.test.ts`

## Scenarios

| #   | class                 | actor              | expectation                                                          |
| --- | --------------------- | ------------------ | -------------------------------------------------------------------- |
| S1  | 🔴 happy · round-trip | a signed-in person | 200; a deactivated field leaves the set, **and the answer survives** |

## S1 is the reader's half of AC 4

`profile-fields.test.ts` proves the stored answers survive a deactivation. This proves the person
stops being asked. Both halves in one sequence, because "absent afterwards" would be equally true of a
field that was never offered — only the earlier 200 containing the key separates them.

The answer is then read straight from the row, because the point of retiring a question rather than
deleting it is that what people already told you is kept.

## Existing coverage, referenced rather than repeated

`profile-fields.test.ts` (462 lines), `profile-field-metadata.test.ts` and `capability-flags.test.ts`
between them meet AC 1 to AC 5 — the type allow-list, the unique flag as a real partial index, the
key that could not name an index, the delete refused while answered, and the read/write split. None
of it is restated here.
