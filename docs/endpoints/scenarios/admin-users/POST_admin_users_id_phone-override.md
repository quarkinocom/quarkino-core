---
id: POST /admin/users/{id}/phone-override
auth: admin
feature: "—"
test: test/endpoint/admin/user-phone-by-support.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: error messages, the notification and the activity feed's label, en and fa
notes: "🔴 Account recovery for an account that signs in by phone: a number in force without its code. `users:manage` does not reach it; a fresh step-up and a reason are required."
perf:
  notBenchable: "each call moves one account's number, refused once the same number is sent again and after six in an hour, so a bench would measure the refusals"
---

# POST /admin/users/{id}/phone-override — scenarios

- **Auth:** admin, `users.phone_override.create` (the capability `phone_override:manage`),
  **plus an unconditional fresh step-up**
- **Depends on:** `GET /admin/users/{id}`
- **Test:** `test/endpoint/admin/user-phone-by-support.test.ts`

#252 (F-068). A change support asks for on `PATCH /admin/users/{id}` waits for the code sent to the new
number, which only the person can enter, signed in. Somebody whose account signs in by phone alone and
who lost that phone cannot sign in to enter it. This is the way back: the number is written at once.

## Unproved, and every pending change dropped

The number is written with `phoneVerifiedAt` cleared. It is a way to sign in by a code sent to it, and
that sign-in sets the mark; until then it counts for no step-up by phone. A pending change, the person's
own or support's, is dropped: this is the number now. The write is tracked, so the step-up cooldown
counts from it.

## Every session ends, and the number it lost is told

The person lost the phone, so the phone may be in somebody's hands with a live session on it. Every
refresh token and every trusted device on the account is revoked, and the audit row counts them
(`sessionsEnded`, `devicesForgotten`). The notice `account.phone_put_in_force_by_support` goes to the
email and, by text, to the number the account lost: if somebody talked support into this, those are
where the real owner still reads. An account with no email is told once, at that number.

## Who may, and who may not be the target

The second-factor reset's rules (`DELETE /admin/users/{id}/second-factor`): its own capability on its
own three-segment resource, held by the super-admin and the developer and by no operational role; an
unconditional fresh step-up; never the caller's own account (`account.phone_override_not_your_own`);
never an operator acting for one organisation (`account.phone_override_is_the_instances`); never an
account holding a role the caller does not outrank. The `reason` is required and kept in the audit row
`user.phone_override` `{ from, to, reason }`. The person's activity feed lists the change, labelled in
their language, and who made it, without the reason.

| #   | Given / When                                                       | Then                                                                                                                                  | Class                 |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| S1  | The capability, fresh; a pending change open                       | 200; the number in force, unverified, pending dropped; audit with the reason; told at the email and the old number; the feed shows it | happy · round-trip    |
| S1b | Two live sessions and a trusted device                             | 200; none left; the audit counts them                                                                                                 | round-trip            |
| S1c | An account with no email                                           | told once, at the number it lost                                                                                                      | happy                 |
| S2  | `users:manage` alone, fresh                                        | 403; the number unchanged                                                                                                             | forbidden             |
| S3  | The capability with a stale step-up                                | 401/403 asking for a step-up; the number unchanged                                                                                    | forbidden             |
| S4  | No `reason`                                                        | 400                                                                                                                                   | validation            |
| S5  | The caller's own account; an operator acting for one organisation  | 403 `account.phone_override_not_your_own`; 403 `account.phone_override_is_the_instances`                                              | ownership · forbidden |
| S6  | A number another account holds; the number the account already has | 409 `account.phone_in_use`; 422 `account.phone_unchanged`                                                                             | conflict · validation |

**Not applicable:** `notfound` and `unauth` (the second-factor reset's tests cover the same guards on the
same route family), `feature-gate`, `locale` (the message is chosen by the notification's own locale),
`list`, `ratelimit` (shared with support's change: six an hour per account, `PATCH /admin/users/{id}` S1d).
