---
id: PATCH /me/profile
auth: user
feature: "—"
test: test/endpoint/account/profile.test.ts
dependsOn:
  - GET /me/profile
  - POST /me/profile/phone/confirm
settings: []
i18n: per-locale
notes: "🔴 A declared required field bites on an edit that never mentions it — and #1086: a phone is REQUESTED here, never written."
---

# PATCH /me/profile — scenarios

- **Auth:** user
- **Depends on:** `GET /me/profile`
- **Test:** `test/endpoint/account/profile.test.ts`

## 🔴 The bundle's AC 4 asks for a field that is not on this endpoint

The criterion reads _"EU profile validation still bites on `PATCH /me/profile` (phone format,
country), with `details.fields` naming the offending field."_ The phone half is exactly right: the
E.164 pattern is on the request schema, so a badly-formatted number is a 400 that names `phone`.

There is no **country** on this endpoint. The account's country lives on an address
(`Address.countryCode`), which belongs to a different bundle's route file. The shape the criterion
is describing, on this endpoint, is a field the **instance declares** — the M35 profile-field
registry, where an operator running an EU instance adds `country` as a `select` and marks it
required. That is how the scenarios below read it, and it is validated by the shared registry with
`details.fields` naming the key. Recorded here rather than worked around: the criterion is
generated, and a generated criterion has been wrong before.

## The sharp half: a required field bites on an edit that never mentions it

`updateProfile` runs the registry over `body.metadata ?? {}` **whether or not the caller sent
metadata**, and writes it only when they did. That asymmetry is deliberate and is the difference
between a required question and a decorative one: validated only on mention, somebody who has never
answered sails past it forever by editing their name (T34.5b AC 4).

S5 is that scenario — a declared, required `country`, and a PATCH carrying only `firstName`, which
must be refused with `country` in `details.fields`. S6 is its partner: the same edit succeeds once
the field is answered. Without S6, S5 proves only that the endpoint is broken.

## 🔴 A phone is REQUESTED here, never written — #1086, and #870 closed with it

`User.phone` is a sign-in identifier: `identifiers.ts` resolves a typed number to an account through
it and `password-login.ts` signs that account in. This endpoint used to write one straight onto the
account, and nothing ever asked the caller to prove they could receive a message on it. Two costs,
and the second grows: a squatter takes a number before its owner registers, and an instance that
later switches on an SMS second factor inherits a population of unproved numbers — a second factor
weaker than the password it protects, that looks stronger.

`phone` stays in the request schema and means something different. A new number opens a **pending**
change (`phone-change.service.ts`); the column moves only when the code sent to that number comes
back through `POST /me/profile/phone/confirm`, which is the one write in the tree that sets
`phoneVerifiedAt`. Keeping the property and changing what it MEANS is additive; moving the request
to its own endpoint would have been breaking, and silently so.

**This also closes #870, which could only meter it.** That issue's own words were _"What closes it
is the email flow's shape — accept the write, hold the number as pending, and only commit it when a
code sent TO that number comes back — and that flow does not exist."_ There is no unique violation
on this write any more, so there is no 400 to read: a taken number and a free one produce the same
status, the same pending state and the same body. **S9 asserts the two as EQUAL** rather than
pinning either — the signal an enumerator reads is the difference, and a test that pinned one side
would stay green if the other moved.

**The six-changes-an-hour ceiling stays, and what it bounds has changed rather than gone.** A
request now spends an SMS through a metered gateway, to a destination the caller chooses, which is
the open-relay shape the email change is rate-limited for. **S9b** asserts it, that it is per
account, and that the rest of the profile stays editable at it; **S9c** asserts that re-sending the
number already stored is neither a change nor a pending one.

**A number nothing can reach is refused up front.** `channelsForKind("sms", …)` — the question the
send path itself asks — answers whether any active gateway carries this dialing code. None, and it
is a 422 before anything is stored (**S1c**). The alternative was to open a pending change and let
it lapse: the same outcome fifteen minutes later with no explanation. This costs no contact data,
because `User.phone` is not the contact number — those are `UserPhone` (`/me/phones`) and
`Address.phone`, and `user-phone.service.ts` says so in as many words.

## Moving or removing the number needs a fresh step-up — F-070

A number is a way in wherever sign-in by phone is on, so moving it is a change of identity by another
column, and the profile form is the one place a stolen session could do it without proving anything. A
`phone` that differs from the stored one, or `null`, is now refused with 403 `STEP_UP_REQUIRED` before
the rate budget is touched, so a refused attempt spends none of the six an hour. With a fresh step-up the
new number starts the two-phase change as before (the code goes to the new number). A body that repeats
the stored number asks for nothing, so a whole-form PATCH from a signed-in session still works. Tests:
`test/endpoint/account/phone-change.test.ts`, S12 (move refused), S12b (removal refused), S12c (move
with a step-up goes through; plain edits and a repeated number need none).

## Removing the number clears its verified mark — F-069

`{ phone: null }` used to leave `phoneVerifiedAt` behind, so the account carried a proof for a number it
no longer had. It is now cleared with the number. Asserted in S2 ("clearing a field is not the same as
omitting it"), which reads the column back.

## What is deliberately unreachable

`email` is not in the request schema and `additionalProperties: false` closes the body, so the
account identity cannot be moved from here at all — moving it is the two-phase flow, behind a fresh
step-up. `role` and `emailVerifiedAt` are refused by the same clause, and S7 asserts all three
together with the row read back afterwards.

| #   | Given / When                                                                  | Then                                                                                                                 | Class      |
| --- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | names and consent in one edit                                                 | 200; the row carries them, and the subsequent read agrees                                                            | round-trip |
| S1b | 🔴 a new phone number (**#1086**)                                             | 200; the rest of the edit applies, `phone` does **not** move, `pendingPhone` is set                                  | round-trip |
| S1c | a number no SMS gateway reaches                                               | 422 naming `phone`; nothing stored, so nothing lapses in silence                                                     | validation |
| S2  | a **different** input: `{ phone: null }` alone                                | the phone is cleared, `phoneVerifiedAt` with it (F-069), and the unmentioned `firstName` survives                    | round-trip |
| S2b | 🔴 a different `phone`, then `phone: null`, with no fresh step-up (**F-070**) | 403 `STEP_UP_REQUIRED` both times; nothing changes and no rate budget is spent (S12, S12b in `phone-change.test.ts`) | forbidden  |
| S2c | the same move with a fresh step-up; then a body repeating the stored number   | 200 and the code goes to the new number; the repeat asks for no step-up and starts nothing (S12c)                    | happy      |
| S3  | 🔴 `0340 123 4567`, then `+0123456789` (AC 4)                                 | 400 `REQUEST_VALIDATION` naming `phone`; nothing written                                                             | validation |
| S4  | 🔴 a declared `country` select, answered `ZZ` (AC 4)                          | 422 naming `country`; metadata untouched                                                                             | validation |
| S5  | 🔴 the same field required, and an edit carrying only `firstName`             | 422 naming `country` — required means required, not "when mentioned"                                                 | validation |
| S6  | the same edit with `country: "IT"`                                            | 200, and the name is written — so S5 is a guard, not a broken endpoint                                               | happy      |
| S7  | `email`, then `role`, then `emailVerifiedAt`                                  | 400 each; the row's email and role are unchanged                                                                     | validation |
| S8  | `preferredLocale: "zz"`                                                       | 422 naming `preferredLocale` — shape passes, the enabled-locale check does not                                       | validation |
| S9  | 🔴 a phone number another account already holds (**#870**, **#1086**)         | 200, **byte-identical to the free case**; neither column moves and the owner keeps their number                      | ownership  |
| S9b | 🔴 seven phone CHANGES in one hour, each to a fresh number                    | six 200s then 429 `account.phone_changed_too_often`; `firstName` still edits; another account is unaffected          | ratelimit  |
| S9c | the number already stored, re-sent eight times                                | 200 every time and **no pending change** — a repeat is not a change, so a whole-form PATCH is not charged            | ratelimit  |
| S10 | no credentials, with a body                                                   | 401 and **no** `details.fields`                                                                                      | unauth     |
| S11 | a successful edit on an account holding a 2FA seed                            | no credential material; the exact key set                                                                            | pii        |

**Not applicable:** `forbidden` as a capability (any signed-in account may edit its own; the
step-up refusal is S2b), `notfound` (the route addresses the caller), `conflict` (there is no longer a collision
this write can cause — that is the whole of #1086, and S9 is what proves it), `feature-gate`,
`list`. `locale` is covered on the GET, which is where the negotiated value is read back.
