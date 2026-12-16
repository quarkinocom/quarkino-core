---
id: POST /me/addresses/{id}/default
auth: user
feature: "—"
test: test/endpoint/account/addresses.test.ts
dependsOn:
  - POST /me/addresses/
settings: []
i18n: n/a
notes: "🔴 AC 1 is a COUNT over the rows — the response can only ever show one of two rows claiming it."
---

# POST /me/addresses/{id}/default — scenarios

- **Auth:** user
- **Depends on:** `POST /me/addresses/`
- **Test:** `test/endpoint/account/addresses.test.ts`

## The invariant is "exactly one", and only the rows can say so

`setDefaultAddress` clears every other default and sets this one in a single transaction. The
failure mode is two rows both flagged — and the response returns the address that was just
promoted, so it looks correct in every case, including the broken one. AC 1 is therefore asserted
as `count({ userId, isDefault: true }) === 1`, plus the individual rows, and never as a field on
the response.

Three addresses rather than two in the main scenario, deliberately: with two, a handler that
_swapped_ the flag rather than clearing all of them would pass.

## Promoting the address that is already default

A 200 and still exactly one. Worth its own scenario because it is what a double-clicked button
sends, and because a `updateMany`-then-`update` written in the wrong order could clear the flag and
then set it on the same row — correct — or clear it and set nothing.

## Reaching another account's address

`makeAddressDefault` looks the row up scoped by `userId` before it touches anything, so a foreign id
is a 404. The scenario asserts two things afterwards: B's row is unchanged, **and** A's own book
still has exactly one default — a handler that cleared the caller's defaults before discovering the
target was not theirs would leave A with none, and A would only find out at checkout.

| #   | Given / When                                         | Then                                                               | Class      |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------ | ---------- |
| S1  | 🔴 three addresses, the third promoted (AC 1)        | 200; exactly one default over the rows, and it is the third        | round-trip |
| S2  | a **different** input: promoting the current default | 200; still exactly one                                             | round-trip |
| S3  | 🔴 A promotes B's address id (AC 2)                  | 404; B's row equal; **A's own book still has exactly one default** | ownership  |
| S4  | an id nobody has                                     | 404 in the standard envelope                                       | notfound   |
| S5  | no credentials                                       | 401                                                                | unauth     |

**Not applicable:** `validation` (no body; the id is a path parameter checked by its params schema),
`forbidden` (ownership is a 404), `conflict`, `feature-gate`, `locale`, `list`, `pii` (the same DTO
as the list), `ratelimit` (app default).
