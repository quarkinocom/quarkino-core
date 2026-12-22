---
id: DELETE /admin/users/{id}/second-factor
auth: admin
feature: "—"
test: test/endpoint/admin/user-second-factor-removal.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: error messages and the notification, en and fa
notes: "🔴 Account recovery: takes the authenticator, the passkeys and the recovery codes in one step. `users:manage` does not reach it; a fresh step-up is required."
perf:
  notBenchable: "the first call removes the second step and every later one answers `changed: false` without writing, so a bench would measure the replay"
---

# DELETE /admin/users/{id}/second-factor — scenarios

- **Auth:** admin, `users.second_factor.destroy` (the capability `second_factor_reset:manage`),
  **plus an unconditional fresh step-up**
- **Depends on:** `GET /admin/users/{id}`
- **Test:** `test/endpoint/admin/user-second-factor-removal.test.ts`

F-277. `clearTwoFactor` used to be called only from the owner's own "disable", which asks for a code
the person no longer has. A person who lost the phone and the recovery codes together, with no
passkey, had no way back in: the journey said "an operator", and no operator route existed.

## What it takes away, and why all at once

The authenticator (secret, enrolment time, replay step), every passkey and every recovery code, in
one transaction. A half-removed second step is a lockout that looks like a fix: an account left with
a passkey and no codes still asks for a second proof the person cannot give. The answer says what was
there, by count, and never carries a secret.

## Who may, and who may not be the target

It is the account-recovery power, so it is its own capability on its own three-segment resource:
`users.*` does not cover `users.second_factor.destroy` by shape and `users:manage` does not name it.
The super-admin and the developer hold it out of the box; no operational role does. The step-up wall
is unconditional, and a stale one is answered with the challenge (`STEP_UP_REQUIRED`), not a flat 403.

An operator acting for one company is refused too (`security.second_factor_is_the_instances`), whatever
their role holds: vouching for who somebody is belongs to the instance. The caller's own account is refused (`security.second_factor_not_your_own`): the owner's route asks
for proof, and this one must not be a way around it. An account that holds a role the caller does not
outrank is refused as for a session revoke (`role.cannot_act_on_role_at_or_above_your_level`).

## The person is told, and an empty call says nothing

The account's holder gets `account.second_factor_removed_by_support` (en and fa, mandatory: it is the
only message that reaches the real owner if somebody else asked support for this) and the customer's
security feed shows the row. An account with no second step answers 200 `changed: false`, writes no
audit row and sends nothing.

| #   | Given / When                                                         | Then                                                                                    | Class                         |
| --- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------- |
| S1  | An authenticator, one passkey and three codes; the capability, fresh | 200 `removed` counts 1, 1, 3; every row gone; one audit row with the counts; one notice | happy · round-trip            |
| S2  | An account with no second step                                       | 200 `changed: false`; no audit row, no notice                                           | happy                         |
| S3  | `users:manage` with a fresh step-up                                  | 403; the second step is still there                                                     | forbidden                     |
| S4  | The capability with a stale step-up, then with a fresh one           | 403 `STEP_UP_REQUIRED`, nothing changed; then 200                                       | forbidden                     |
| S5  | The caller's own account                                             | 403 `security.second_factor_not_your_own`; nothing removed                              | ownership                     |
| S6  | A developer's account, asked by a super-admin-less operator          | 403 `role.cannot_act_on_role_at_or_above_your_level`; the passkey stays                 | ownership · forbidden         |
| S6b | A company's own operator holding the capability, fresh step-up       | 403 `security.second_factor_is_the_instances`; the second step is still there           | forbidden · ownership         |
| S7  | An id nobody has; no cookie; a customer                              | 404; 401; 403                                                                           | notfound · unauth · forbidden |

**Not applicable:** `validation` (no body, and the id is a path segment), `conflict` (the call is
idempotent: the second answers `changed: false`), `feature-gate`, `locale` (the message is chosen by
the notification's own locale), `list`, `ratelimit` (the admin tier).
