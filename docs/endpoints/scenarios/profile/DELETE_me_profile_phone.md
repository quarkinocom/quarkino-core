---
id: DELETE /me/profile/phone
auth: user
feature: "—"
test: test/endpoint/account/phone-change.test.ts
dependsOn:
  - PATCH /me/profile
settings: []
i18n: n/a
notes: "🔴 Takes no id — only the session decides whose request is cancelled. Deliberately NOT behind the step-up the email cancel sits behind."
---

# DELETE /me/profile/phone — scenarios

- **Auth:** user
- **Depends on:** `PATCH /me/profile` with a `phone`
- **Test:** `test/endpoint/account/phone-change.test.ts`

## 🔴 A guard in front of the brake is a guard on the wrong pedal

`DELETE /me/profile/email` sits behind an unconditional fresh step-up. This one deliberately does
not, and the asymmetry is reasoned rather than inherited. Cancelling is the SAFE direction: it undoes
a change rather than making one, and the person who most needs it is somebody who has just read
`account.phone_change_requested` on their email and did not ask for any of it. A wall in front of
that is a wall in front of the remedy.

## Cancelling nothing is a 200

The resource is a **state**, not a row a caller can name. A 404 would report whether a change was in
flight — to a caller who may be the attacker rather than the owner — and a browser retrying a
request it is unsure about should not be told it did something wrong.

## Clearing the number does this too

`PATCH /me/profile` with `phone: null` cancels any pending change as well as clearing the column:
somebody removing their number is not still asking for a new one. That removal is immediate and
needs no proof, which is the deliberate asymmetry with claiming one — proof is what it takes to
CLAIM an identifier, and demanding some to give one up would strand a person who has lost their
phone.

| #   | Given / When                                            | Then                                                                         | Class      |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| S6  | a change is pending; cancel                             | 200 `{ pending: null }`; number, code hash and expiry null                   | round-trip |
| S6b | nothing is pending; cancel                              | 200 — absence is not an error                                                | edge       |
| S6c | `PATCH /me/profile` with `phone: null`                  | the column AND the pending change go together                                | round-trip |
| S11 | 🔴 two accounts each with a change pending; one cancels | only the caller's is cleared — cancelled by SESSION, never by pending number | ownership  |
| S12 | no credentials                                          | 401                                                                          | unauth     |

**Not applicable:** `validation` (no body, no query), `notfound` (see above), `conflict`,
`feature-gate`, `locale`, `list`, `ratelimit` (app default; the metered half of the pair is the
request, which chooses an SMS recipient and is bounded per account in `profile.service.ts`).
