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
   did it. Two sources are merged: sign-in attempts, and a short list of account acts (second step on or
   off, codes renewed, password set, changed, removed or reset, email changed, sessions ended by support,
   account closed or opened).
2. For a sign-in they do not know, `GET /me/security/login-history`: method, door, reason of a failure,
   the name that was typed, signals.
3. The page offers the next step beside a row: end [sessions](sessions.md), change the
   [password](password-and-step-up.md), forget [browsers](second-step.md).

**Result.** They know, or they have locked the stranger out.

**If, and else.**

| What is different                                  | Answer                                                              | What the person sees                        | Next                                    |
| -------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------- | --------------------------------------- |
| A new account                                      | 200, empty                                                          | "Nothing yet"                               | Nothing                                 |
| Signs in by codes only                             | 200, empty or old                                                   | "Nothing", though they come daily (Found 1) | [Sessions](sessions.md) shows the truth |
| Unknown sort field or parameter                    | 400 `REQUEST_VALIDATION`                                            | A screen's bug                              | Fix                                     |
| A page past the end                                | 200, no rows, the true `total`                                      | Back to the last page                       | Nothing                                 |
| Failed attempts by a stranger typing their address | 200, rows `sign_in_failed`                                          | Alarming, and cannot be stopped by them     | A second step                           |
| A failure of a kind without its own sentence       | 200, general label                                                  | "Failed sign-in attempt"                    | `login-history` has the reason          |
| Persian                                            | 200, Persian labels                                                 | Right to left; addresses left to right      | Nothing                                 |
| Session ran out                                    | 401 `auth.access_expired` or `auth.missing_or_invalid_access_token` | One refresh                                 | Nothing                                 |

**What else changes.** Nothing is written. Answers are `private, no-store`.

**Order and time.** Both halves are cut at the same retention line, so the feed never shows an old act
without the sign-ins around it. A row may appear between two pages; the order is by time.

**Can it be taken back.** Nothing to take back; a person cannot remove a row.

## Seen as a product

1. **Found:** src/services/auth/auth.service.ts:177 writes no attempt for a code sign-in (see
   [signing-in.md](signing-in.md#seen-as-a-product)), so the feed is empty exactly for the default door.
   A feed that says nothing is read as "nothing happened".
2. **Found:** src/services/security/activity-feed.service.ts:136. `actorId = me` is not narrowed to acts
   on me: an operator who closes somebody's account reads "account deactivated" in their own feed, and
   one who ends a customer's session reads that support ended theirs.
3. Not in the feed: passkeys added and removed, sessions ended by the owner, identities linked and
   removed, contact numbers, a sign-in email changed by the owner, recovery code used. (checked in code:
   the allow-list, src/services/security/activity-feed.service.ts:49-68)
4. **Found:** src/services/security/activity-feed.service.ts:87 with src/i18n/messages/en/security.ts:17-24. Labels are missing for the reasons `expired`, `twofa_required`, `risk_challenge_failed` and
   `challenge_reused`; the general sentence is shown, so a half-finished Google sign-in reads as an
   attack.
5. Open question: should a row lead to "this was not me", one press that ends all sessions and asks for
   a new password?

## Operations told here

| Operation                        | Journey | Scenario document                                                                       |
| -------------------------------- | ------- | --------------------------------------------------------------------------------------- |
| `GET /me/security/activity`      | J1      | [scenario](../../endpoints/scenarios/account-security/GET_me_security_activity.md)      |
| `GET /me/security/login-history` | J1      | [scenario](../../endpoints/scenarios/account-security/GET_me_security_login-history.md) |
