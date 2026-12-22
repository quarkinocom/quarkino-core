---
id: POST /me/phones/
auth: user
feature: "—"
test: test/endpoint/account/user-phones.test.ts
dependsOn:
  - POST /auth/otp/verify
settings: []
i18n: n/a
notes: "🔴 Two people may store the SAME number — the uniqueness is (userId, number) and never global."
---

# POST /me/phones/ — scenarios

- **Auth:** user
- **Depends on:** `POST /auth/otp/verify`
- **Test:** `test/endpoint/account/user-phones.test.ts`

## The defect this endpoint exists to not have

The plausible wrong implementation "simplifies" by making the login identifier the primary contact
row. That merges identity and contact again, and it is the entire defect M54 was raised for: a
household landline can be held by exactly one account when the column is `@unique` across the
instance.

So the two strongest assertions are that **two different people may store the same number** and that
**`users.phone` is byte-identical afterwards**, both in the criterion block above. What this
endpoint-shaped block adds is the contract around them.

## A national number, and two adds at once

A number typed in its national form (`0912…`) is completed with the instance's
`auth_default_calling_code`, by the same helper the sign-in door uses; with no setting it is refused,
naming the format (F-270). Two adds of one number at the same moment answer one 201 and one
`contact.phone_duplicate` (400): the second reaches the unique index and is read as the duplicate
(F-269), never as a 500.

## The number is validated loosely here and strictly in the service

The schema bounds the length — 6 to 32 characters — and does **not** carry a pattern. That is
argued in the schema file: a JSON-Schema pattern would reject `+39 340 123 4567`, a number this
system accepts and normalises, and it would refuse it with a body saying only that a pattern failed.
The service runs `normalisePhoneNumber` and answers with a message naming the expected format.

The length bound is doing real work: it is what stops a megabyte of text reaching a regex. Both
layers answer 400, so only the field map distinguishes which one did — which is why S3 exists.

| #   | Given / When                          | Then                                                    | Class      |
| --- | ------------------------------------- | ------------------------------------------------------- | ---------- |
| S1  | `+39 340 123 4567` with a label       | 201; the row is the caller's, E.164, and primary        | round-trip |
| S2  | no `number`, then an unknown property | 400 naming `number`, then 400; nothing written          | validation |
| S3  | 🔴 a 550-character "number"           | 400 from the schema — the normaliser is never handed it | validation |
| S4  | no credentials, whatever the body     | 401 and **no** `details.fields`                         | unauth     |
| S5  | any successful add                    | the exact key set; the owner's id appears nowhere       | pii        |

**Also covered, in the criterion-shaped block above it:** two people storing the same number, one
person refused a duplicate of their own with a reason, punctuation not creating a second row,
`users.phone` untouched, a contact number not becoming a login identifier, the login identifier's
instance-wide uniqueness holding, E.164 normalisation, a number with no country code refused with
the format named, the first number becoming primary unasked, and `verifiedAt` exposed as null.

**Not applicable:** `forbidden`, `notfound` (nothing is addressed by id), `ownership` (the
id-bearing verbs carry that class), `feature-gate`, `locale`, `list`, `ratelimit` (app default).
