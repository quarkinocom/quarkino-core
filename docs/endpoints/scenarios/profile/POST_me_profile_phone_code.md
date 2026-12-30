---
id: POST /me/profile/phone/code
auth: user
feature: "—"
test: test/endpoint/account/phone-change.test.ts
dependsOn: []
settings: []
i18n: errors
notes: "For the number the account HAS and nobody proved; a new number is `PATCH /me/profile`."
perf:
  notBenchable: "it sends a real SMS and is counted, six an hour for each account"
---

# POST /me/profile/phone/code — scenarios

- **Auth:** user, no step-up
- **Followed by:** `POST /me/profile/phone/confirm`
- **Test:** `test/endpoint/account/phone-change.test.ts`

A number that support or an import wrote is unproved. `PATCH /me/profile` with the same number is no change, so it
sends nothing, and where the instance requires a phone it cannot be removed and added again. This sends a code to it.

**Why no step-up.** Nothing moves: the number already signs the account in, by a code sent to it, and that sign-in
proves it too. An account with a phone and nothing else cannot step up until its number is proved. With a stolen
session one can make the instance send the owner a message, six an hour, and the proof opens no step-up by phone
until its cooldown has passed. The code never puts a number back: its stored hash is not a change's, and it is
spent only while the account's number is still the one it was sent to.

**A number another account verified.** It cannot be this account's: `User.phone` is unique.

| #   | Given / When                                               | Then                                                                                                                                    | Class      |
| --- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| V1  | 🔴 an unproved number; then its code                       | 200 `{ pending: { phone, expiresAt } }`, without the code; confirming it is `changed`, and `phoneVerified` is true; the code works once | happy      |
| V2  | 🔴 a verified number; no number                            | 409 `account.phone_already_verified`; 422 `account.phone_not_set`; nothing sent                                                         | conflict   |
| V3  | no gateway reaches the number                              | 422 `account.phone_verification_unavailable`; nothing stored                                                                            | validation |
| V4  | 🔒 the number is replaced while the code is out            | `unavailable`; the new number stays, unproved                                                                                           | race       |
| V5  | 🔒 another account's code                                  | 422; neither is verified                                                                                                                | ownership  |
| V6  | 🔴 three changes and three codes in an hour, then one more | 429 `account.phone_changed_too_often`                                                                                                   | ratelimit  |
| V7  | an expired code; a guest                                   | `expired`; 401                                                                                                                          | unauth     |

**Not applicable:** `list`, `feature-gate`; `notfound`: the account is the caller's own.
