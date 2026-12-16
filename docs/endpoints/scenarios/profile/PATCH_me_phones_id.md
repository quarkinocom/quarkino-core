---
id: PATCH /me/phones/{id}
auth: user
feature: "—"
test: test/endpoint/account/user-phones.test.ts
dependsOn:
  - POST /me/phones/
settings: []
i18n: n/a
notes: "An edited number is re-normalised, not stored as typed — the same rule as the create, on a different path."
---

# PATCH /me/phones/{id} — scenarios

- **Auth:** user
- **Depends on:** `POST /me/phones/`
- **Test:** `test/endpoint/account/user-phones.test.ts`

## The second door to normalisation

The create normalises. So must this — and the two are separate code paths, which is exactly the
shape where one of them drifts. A number edited into `+39 (02) 1234 5678` and stored as typed would
never match the same number saved through the create, and `(userId, number)` uniqueness would stop
catching the duplicate it exists to catch.

## Absent and null are different

The update body carries every field optionally, so omitting `label` leaves it alone while sending
`label: null` clears it. `minProperties: 1` makes a PATCH naming nothing a 400 rather than a
cheerful no-op: an empty edit is a mistake in the caller.

## A stranger's id is a 404, never a 403

A 403 would confirm the id names something. That is asserted in the criterion block for all three
id-bearing verbs at once.

| #   | Given / When                             | Then                                                  | Class      |
| --- | ---------------------------------------- | ----------------------------------------------------- | ---------- |
| S1  | 🔴 a new number with punctuation         | 200; the row holds the E.164 form, not what was typed | round-trip |
| S2  | a **different** input: `{ label: null }` | the label is cleared and the number is untouched      | round-trip |
| S3  | `{}`, then an unknown property           | 400 both — `minProperties: 1` and a closed body       | validation |
| S4  | an id nobody has                         | 404 in the standard envelope                          | notfound   |
| S5  | no credentials                           | 401                                                   | unauth     |

**Also covered, in the criterion-shaped block above it:** a stranger's id answering 404 on this
verb, and the duplicate refusal a person gets for their own number.

**Not applicable:** `forbidden` (ownership is a 404), `conflict` (the duplicate case is asserted on
the create, where the rule lives), `feature-gate`, `locale`, `list`, `pii` (the same DTO as the
list, asserted there), `ratelimit` (app default).
