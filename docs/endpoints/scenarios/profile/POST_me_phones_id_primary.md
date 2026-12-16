---
id: POST /me/phones/{id}/primary
auth: user
feature: "—"
test: test/endpoint/account/user-phones.test.ts
dependsOn:
  - POST /me/phones/
settings: []
i18n: n/a
notes: "🔴 Counted over the rows, with THREE numbers — with two, a handler that swapped the flag would pass."
---

# POST /me/phones/{id}/primary — scenarios

- **Auth:** user
- **Depends on:** `POST /me/phones/`
- **Test:** `test/endpoint/account/user-phones.test.ts`

## "Exactly one" is a count, and two rows are not enough to test it

The response returns the number that was just promoted, so it looks correct even when a second row
is still flagged. The assertion is therefore
`count({ userId, isPrimary: true }) === 1` — and the scenario uses **three** numbers, because with
two a handler that _swapped_ the flag rather than clearing all of them would pass.

## A refused promotion must not disturb the caller's own list

A handler that cleared its own primaries before discovering the target was not its own would leave
the caller with **none**, and they would find out the next time something read their primary number.
S3 asserts the caller still has exactly one, alongside the 404 and the stranger's row being
untouched.

| #   | Given / When                                     | Then                                                                    | Class      |
| --- | ------------------------------------------------ | ----------------------------------------------------------------------- | ---------- |
| S1  | 🔴 three numbers, the third promoted (AC 4)      | 200; exactly one primary over the rows, and it is the third             | round-trip |
| S2  | a **different** input: promoting the current one | 200; still exactly one                                                  | round-trip |
| S3  | 🔴 a stranger's id                               | 404; the caller still has exactly one primary; the stranger's is intact | ownership  |
| S4  | no credentials                                   | 401                                                                     | unauth     |

**Also covered, in the criterion-shaped block above it:** the first number becoming primary unasked,
a promotion clearing the previous one, and a promotion never touching another person's rows.

**Not applicable:** `validation` (no body; the id is a path parameter with its own params schema),
`forbidden` (ownership is a 404), `notfound` (S3 is the same shape and the criterion block carries
the plain case), `conflict`, `feature-gate`, `locale`, `list`, `pii`, `ratelimit`.
