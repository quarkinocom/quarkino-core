---
id: POST /me/profile/phone/confirm
auth: user
feature: "—"
test: test/endpoint/account/phone-change.test.ts
dependsOn:
  - PATCH /me/profile
settings: []
i18n: n/a
notes: "🔴 Sets `User.phoneVerifiedAt` from a code sent to the number — pinned by test/endpoint/_meta/verification-stamps.test.ts."
perf:
  notBenchable: "a code is single-use by design — after the first request every other one measures the 422"
---

# POST /me/profile/phone/confirm — scenarios

- **Auth:** user (no step-up — see below)
- **Depends on:** `PATCH /me/profile` with a `phone`, which is what opens the pending change
- **Test:** `test/endpoint/account/phone-change.test.ts`

## Where the request half is, and why it is not here

`POST /me/profile/phone/code` asks for a code to the number the account already has, and this confirms that one too
(`changed`; `unavailable` when the number was replaced meanwhile). For a NEW number there is no request beside this. `PATCH /me/profile` has always accepted a `phone`
and still does; what changed in #1086 is what the property MEANS — it opens a pending change rather
than writing the column. Giving the request its own endpoint would have meant removing `phone` from
that body, which is breaking, and breaking in the worst way available: an existing client would
have gone on sending it and gone on getting 200, with nothing happening.

## Three outcomes, one status code

`changed`, `expired` and `unavailable` all answer 200 with an `outcome` in the body. They are three
different things to tell somebody and one HTTP fact: the request was well-formed and the code was
this caller's. Splitting them across status codes would make "somebody else took that number while
you were typing" indistinguishable from "that code is wrong" to a client that branches on the
status — and those two need opposite advice. A code that names **no** pending change, or another
account's, is the 422, and it says nothing about which of those it was.

## 🔴 The lookup is by the caller AND the code (F-286)

`confirmPhoneChange` finds the CALLER's row whose stored hash is the peppered hash of the submitted
code. The column is not unique: two people with an open change can hold the same six digits, and a
unique column made the second request fail in the database. Because the lookup is scoped to the
caller, a valid code is only ever a valid code for the person whose change it belongs to, which is
S8: the attacker holds their own live change AND the victim's code, and must not be able to spend
the second on the first.

## Why no step-up, when the email change demands one

The email change moves the recovery channel: a stolen session that completes it owns every future
password reset. This does not. The phone is a sign-in identifier, so moving it is worth nothing
without the password — and this endpoint already demands a secret the caller can only hold by
controlling the new number, which is a stronger proof than a step-up rather than a weaker one.

| #   | Given / When                                                | Then                                                                      | Class      |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------------- | ---------- |
| S2  | the code sent to the new number                             | 200 `changed`; `phone` **and `phoneVerifiedAt`** written, pending cleared | round-trip |
| S2b | the same code a second time                                 | 422 — a spent code is indistinguishable from a fabricated one             | happy/neg  |
| S3d | somebody else claims the number while the change is open    | 200 `unavailable`; the caller's own number undamaged, pending cleared     | conflict   |
| S7  | the window has passed                                       | 200 `expired`; nothing committed, the lapsed row cleared                  | edge       |
| S8  | 🔴 another account's live code                              | 422; neither account moves                                                | ownership  |
| S8b | 🔴 a code naming no change, then another account's live one | the two 422 bodies are identical, byte for byte                           | leakage    |
| S9  | no credentials                                              | 401                                                                       | unauth     |
| S10 | any refusal                                                 | carries no personal data                                                  | leakage    |

**Also covered, in the blocks around them:** `validation` (the body schema requires a non-empty
`code` and pins no length — a schema that rejected five digits differently would answer "how long is
the code" to somebody who was never sent one), and `ratelimit` (10 per 15 minutes, which is the
window an attacker has against a six-digit secret).

**Not applicable:** `notfound` (a missing pending change is the 422, never a 404 — a 404 would
report whether a change was in flight), `feature-gate`, `locale`, `list`.
