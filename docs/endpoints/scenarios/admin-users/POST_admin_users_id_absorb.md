---
id: POST /admin/users/{id}/absorb
auth: admin
feature: "—"
test: test/endpoint/admin/user-absorb.test.ts
dependsOn:
  - GET /admin/users/{id}
settings: []
i18n: n/a
notes: "🔴 Not undone. Every refusal is shown to have written nothing, table by table; `users:manage` does not reach it."
perf:
  notBenchable: "each call ends an account, so every request after the first is the replay (`absorbed: false`, which reads two rows) or a 403 for a closed account: a bench would measure the replay and leave the dataset with one account fewer per run"
---

# POST /admin/users/{id}/absorb — scenarios

- **Auth:** admin, `user_merges.create` (the capability `users:merge`), **plus an unconditional fresh
  step-up**
- **Depends on:** `GET /admin/users/{id}`
- **Test:** `test/endpoint/admin/user-absorb.test.ts`

The account in the path absorbs the account in the body (M81 T81.12, D81.10): what is that person's
moves to it, a balance through the wallet's ledger, and the absorbed account is closed for good and
names its survivor. What a merge does to each table is `test/integration/account-merge.test.ts`; this
document is the door.

## The act is not undone, so the refusals are the feature

There is no un-merge: afterwards the two accounts' rows cannot be told apart, and one of them had its
sessions and second factor destroyed. So the interesting half of this endpoint is everything it says
no to, and each "no" is asserted the only way that means anything here: **no table changed**. A 403
that had already moved an address would still be a 403.

## Two gates, and neither is `users:manage`

`user_merges.create` is its own permission on its own resource. `users.*` does not cover it by its
shape, and `users:manage` does not name it: whoever may edit a profile or deactivate an account is not
thereby trusted to hand one person another's orders. No system role holds `users:merge` but the
super-admin.

The step-up wall is unconditional, as it is for a support session and for the same reason: the whole
risk is an unattended session starting it. A stale step-up is answered with the **challenge**, never a
flat 403, so a panel can ask the operator to prove themselves.

## Who is never merged

`account.merge_refused` (403), with the reason in the message: the operator's own account, an
administrator on either side (a merge must be neither a way to a role nor a way to end one), an
account that is closed or was already absorbed elsewhere, and accounts of different organisations.
These are about WHO, and no retry changes them.

## What only blocks

`account.merge_blocked` (409): something stands in the way that somebody can clear. A hold on the
absorbed account's balance (`wallet_hold`), a frozen wallet there (`wallet_frozen`), two active
memberships in one plan category (`membership_conflict`). Nothing was changed; the same request can be
sent again.

## Asked again

The same pair a second time answers 200 with `absorbed: false` and writes nothing, so a panel that
retried a request whose answer it lost is told the truth and moves no money twice.

| #   | Given / When                                                             | Then                                                                                                      | Class      |
| --- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | `users:merge`, a fresh step-up, a customer absorbing a customer          | 200 `absorbed: true`; read back: balance through two ledger entries, tombstone, sessions, one audit row   | happy      |
| S2  | a **different** input: the absorbed account has no wallet and an address | 200; the address is the survivor's; no ledger entry was written                                           | happy      |
| S3  | the same request again                                                   | 200 `absorbed: false`; no table changed                                                                   | conflict   |
| S4  | no `fromUserId`; no `reason`; a reason of 501 characters; an extra field | 400 naming the field; no table changed                                                                    | validation |
| S5  | no cookie, then a garbage token                                          | 401 both                                                                                                  | unauth     |
| S6  | 🔴 `users:manage` and a fresh step-up, without `users:merge`             | 403; no table changed                                                                                     | forbidden  |
| S7  | 🔴 `users:merge` and a stale step-up                                     | 403 `STEP_UP_REQUIRED`, the challenge; no table changed                                                   | forbidden  |
| S8  | 🔴 the operator's own id, in the path and then in the body               | 403 `account.merge_refused`; no table changed                                                             | forbidden  |
| S9  | 🔴 an administrator absorbed, and an administrator absorbing             | 403 `account.merge_refused`; no table changed                                                             | forbidden  |
| S10 | an id nobody has, in the path and then in the body                       | 404 `user.not_found` both; no table changed                                                               | notfound   |
| S11 | 🔴 an active hold on the absorbed account's wallet                       | 409 `account.merge_blocked`; no table changed; released, the same request is 200                          | conflict   |
| S12 | the 200 body                                                             | exactly `fromUserId`, `intoUserId`, `absorbed`, `moved` (counts), `dryRun`: no email, no name, no balance | pii        |
| S13 | the merge that succeeded                                                 | the survivor's detail (`GET /admin/users/{id}`) holds the moved address; the absorbed account is a 404    | round-trip |
| S14 | a survivor that has a second factor (M81 review A3)                      | 200: an operator is not refused by it; the survivor is sent `account.absorbed_another`, once              | happy      |
| S15 | 🔴 `dryRun: true`, then the same without it                              | 200: `moved` as the merge then answers it; no table changed, no audit entry, nobody told                  | happy      |
| S16 | `dryRun: true` with a hold on the balance; without a fresh step-up       | 409 `account.merge_blocked` and 403, as the merge                                                         | conflict   |

**Not applicable.** `ownership`: an operator's route over two accounts, neither the caller's (S8 is
the boundary). `feature-gate`: the kernel's, behind no feature. `locale`: no translatable content;
the two refusals are message keys in the kernel's catalogue. `list`: not a collection. `ratelimit`:
the admin surface's general limit and nothing of its own; the step-up wall is what paces it.

## The survivor is told (M81 review A3)

A merge adds ways of signing in to the surviving account, so its holder is sent
`account.absorbed_another` once the merge has committed (a mandatory security notice; S14). A
second factor on the surviving account refuses a merge made on a provider's word
(`identityApi.attachVerifiedPhone` with `absorb`) and does **not** refuse this route: the operator is
a named person behind a step-up, and the reason is on the audit entry. `docs/identities.md` ("One
account from two") tells both.

## What the work found

- The export of a person's wallet read the 1.0 enum for a ledger entry's kind, which is null for
  every kind registered since: a merged-in balance read as `kind: null`. Fixed with this task.
- `users:manage` reaching every `users.*` permission by shape is why the merge is a resource of its
  own. As an action of `users` it would have been granted to every holder of `users:manage` on
  upgrade.
