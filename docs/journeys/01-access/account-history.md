# Account history

An account holder checks whether somebody else was here: a readable feed of what happened, and the raw
list of sign-ins.

## Who, and what must be true first

- Any account holder with a session. Nothing is changed here, so it can be read inside a support visit too.
- Rows are kept for `security_log_retention_days` (180); a worker deletes older attempts.

## The map

```mermaid
flowchart LR
  N["Notice: new device, code used, suspicious"] --> A["GET /me/security/activity"]
  A -->|"a sign-in I do not know"| H["GET /me/security/login-history"]
  H --> Q{"Was it me?"}
  Q -->|"no"| S["End sessions, change password"]
  Q -->|"yes"| E["Nothing"]
```

## Journeys

### J1. Somebody got a notice and wants to know what happened

**Where they are.** Security page, from the link in a notice.

1. `GET /me/security/activity` (paged; sort by time, date bounds). Each row has a time, a `type`, a
   `label` in the request's language, address and browser for sign-ins, and `performedBy` when support
   did it. Two sources are merged: sign-in attempts (by password, code or Google), and a short list of
   account acts: the person's own (second step on or off, passkey added or removed, codes renewed,
   password set, changed, removed, or reset asked and done) and those done to them (support visit
   started or ended, sessions ended by support, second step removed by support, email changed, account
   closed or opened). An operator's act on somebody else is in that person's feed, not the operator's.
2. For a sign-in they do not know, `GET /me/security/login-history`: method, door, reason of a failure,
   the name that was typed, signals.
3. The page offers the next step beside a row: end [sessions](sessions.md), change the
   [password](password-and-step-up.md), forget [browsers](second-step.md).

**Result.** They know, or they have locked the stranger out.

**If, and else.**

| What is different                                  | Answer                                                              | What the person sees                    | Next                           |
| -------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------- | ------------------------------ |
| A new account                                      | 200, empty                                                          | "Nothing yet"                           | Nothing                        |
| Signs in by codes only                             | 200, rows of the code sign-ins                                      | Each sign-in, and each wrong code       | Nothing                        |
| Unknown sort field or parameter                    | 400 `REQUEST_VALIDATION`                                            | A screen's bug                          | Fix                            |
| A page past the end                                | 200, no rows, the true `total`                                      | Back to the last page                   | Nothing                        |
| Failed attempts by a stranger typing their address | 200, rows `sign_in_failed`                                          | Alarming, and cannot be stopped by them | A second step                  |
| A failure of a kind without its own sentence       | 200, general label                                                  | "Failed sign-in attempt"                | `login-history` has the reason |
| Persian                                            | 200, Persian labels                                                 | Right to left; addresses left to right  | Nothing                        |
| Session ran out                                    | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh                             | Nothing                        |

**What else changes.** Nothing is written. Answers are `private, no-store`.

**Order and time.** Both halves are cut at the same retention line, so the feed never shows an old act
without the sign-ins around it. A row may appear between two pages; the order is by time.

**Can it be taken back.** Nothing to take back; a person cannot remove a row.

## Seen as a product

1. **Fixed (F-020):** `verifyOtpAndLogin` records every outcome of the code door in the sign-in ledger (`recordOtp` in `src/services/auth/auth.service.ts`), so the feed, the new-device notice and the abuse count see it.
2. **Fixed (F-267):** the acts a person performed count only when they are `account.*`; an operator's
   `user.*` or `impersonation.*` act is found by its target, so it is in the feed of the person it was
   done to (`listSecurityActivity` in `src/services/security/activity-feed.service.ts`).
3. Not in the feed: sessions ended by the owner, identities linked and removed, contact numbers, a
   phone changed by an operator, recovery code used. (checked in code: the allow-list
   `CUSTOMER_VISIBLE_ACTIONS`, src/services/security/activity-feed.service.ts:48-72)
4. **Fixed (F-268):** `src/i18n/messages/en/security.ts` has a label for each of `expired`, `twofa_required`, `risk_challenge_failed` and `challenge_reused`, which `loginKey` in `activity-feed.service.ts` picks.
5. Open question: should a row lead to "this was not me", one press that ends all sessions and asks for
   a new password?

## Operations told here

| Operation                        | Journey | Scenario document                                                                       |
| -------------------------------- | ------- | --------------------------------------------------------------------------------------- |
| `GET /me/security/activity`      | J1      | [scenario](../../endpoints/scenarios/account-security/GET_me_security_activity.md)      |
| `GET /me/security/login-history` | J1      | [scenario](../../endpoints/scenarios/account-security/GET_me_security_login-history.md) |
