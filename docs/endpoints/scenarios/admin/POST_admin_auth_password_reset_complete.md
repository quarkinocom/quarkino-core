---
id: POST /admin/auth/password-reset/complete
auth: public
feature: "—"
test: test/endpoint/admin/admin-password-reset.test.ts
dependsOn:
  - POST /admin/auth/password-reset
settings: []
i18n: n/a
notes: "Single-use is enforced by the WRITE, not by the read — `updateMany` names the token in its WHERE clause, so two requests carrying one token cannot both win. Ends EVERY session, not the others."
---

# POST /admin/auth/password-reset/complete — scenarios

- **Tier:** 4 · **Auth:** public · **Area:** admin · **Test:** `test/endpoint/admin/admin-password-reset.test.ts`

## Single-use lives in the write

The obvious shape — find the account by token hash, check the expiry, then update by id — is a
check-then-act. Two requests carrying the same token both pass the read and both set a password; the
second wins, so the link is "single-use" only in the sense that the person who used it first does not
have the account. This repository has already shipped that bug once, in the data-export claim
(#1081), and wave 3 exists because of the family.

So the spend is one statement:

```ts
prisma.user.updateMany({
  where: { id, passwordResetTokenHash: tokenHash },
  data: { passwordHash, passwordChangedAt: new Date(), passwordResetTokenHash: null, ... },
});
```

`updateMany` rather than `update` because the caller needs to tell "already spent" from "no such
user" by the count rather than by catching a throw. S3 drives two concurrent completions and asserts
exactly one 200, exactly one 400, and that the stored hash matches exactly one of the two passwords —
not merely that the endpoint answered twice.

## Every refusal is the same refusal

Unknown, expired, already spent: one message. The token is a 256-bit secret, so there is nothing to
enumerate and no reason to distinguish them — and one message means no client can build a screen that
leaks which.

A password the policy refuses is a **422** — a different code from the generic 400 above, because it
is a different refusal with a different fix: the token was fine, the password was not. It is raised
**before** the token is spent, so a fat-fingered password does not cost somebody their only link.

🔴 The scenario asserting this uses a BREACHED password rather than a short one. A short password is
refused by the route's own `minLength`, so the first version of this scenario passed with the policy
call deleted — it was testing the schema. `breachCheck` is a rule the schema cannot express.

## EVERY session, not the others

The difference from a signed-in password change (#805, which keeps the acting session). The person
completing a reset is not signed in, so every live session belongs either to somebody else or to a
device they have decided to stop trusting. AC4 of the issue, and the reason the mail says so.

## M64's defences are neither read, cleared, nor fed

Not reading them is what makes a reset a way back in rather than a second door that is also locked;
not clearing them is what stops the reset becoming a way around them. And a failed completion records
**no login attempt at all** — otherwise anybody could shut an administrator out of sign-in by posting
at an unauthenticated endpoint, turning the recovery path into a denial of service.

🔴 **The mechanism that bites first is the anti-automation CHALLENGE, not the lockout.** After three
failures from one address the sign-in answers `200 { challengeRequired: true }` — to the correct
password as well — and the lockout's five is never reached. The first version of S9b asserted a
lockout and failed for that reason. S9 asserts that failed completions leave a real session
reachable; S9b asserts that the defence they must not trigger is live and does engage, so S9's green
means something.

## Not applicable

`unauth`/`forbidden` (public by design), `notfound` (an unknown token is the generic 400),
`ownership` (the token IS the claim of ownership), `list`, `feature-gate`.

| #   | Given / When                                | Then                                                                | Class      |
| --- | ------------------------------------------- | ------------------------------------------------------------------- | ---------- |
| S1  | a link, then the new password at sign-in    | 200; the new password works and the old one does not                | happy      |
| S2  | the same link twice                         | 400 the second time                                                 | round-trip |
| S3  | two concurrent completions on ONE token     | exactly one 200 and one 400; the row matches exactly one password   | conflict   |
| S4  | a link whose expiry has passed              | 400; the password is unchanged                                      | validation |
| S5  | a token never issued, beside an expired one | the same code and the same message                                  | security   |
| S6  | a session live at the moment of completion  | 401 on its next admin request                                       | security   |
| S7  | a completion                                | one audit row, and the account holder is told                       | validation |
| S8  | a password the policy refuses               | 400, and the link is still unspent                                  | validation |
| S9  | eight bad tokens, then a correct sign-in    | no login attempts recorded; the sign-in succeeds                    | security   |
| S10 | any issued link                             | its life is `ADMIN_PASSWORD_RESET_TTL_MINUTES`, not a request value | round-trip |
