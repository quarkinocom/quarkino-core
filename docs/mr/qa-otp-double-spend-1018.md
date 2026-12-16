# The OTP double-spend, measured

The reproduction #1018 asked for before anyone fixes it. **Tests only — no source file is touched.**

## What it found

One emailed code, N simultaneous `POST /auth/otp/verify`, returning account:

| simultaneous presentations | sessions minted |
| -------------------------- | --------------- |
| 2                          | 1               |
| 3                          | 2               |
| 4                          | 3               |
| 6                          | 5               |
| **8**                      | **8**           |

At eight, every request is accepted: eight `access_token` cookies and eight `refresh_tokens` rows
from one six-digit code. This is not a narrow window that occasionally admits a second request — the
bound is how many reads land before the first write, and nothing limits that.

The same shape on a **brand-new** account mints several sessions and exactly one `users` row. That is
the sharpest part of #1018's reading confirmed: `verifyOtpAndLogin` carries a comment reasoning about
two simultaneous verifies racing to create the user, solved by leaning on the unique index — and it
sits three lines above the token write that has no such reasoning. The row the author thought about
survives; the one they did not is spent eight times.

Afterwards the data looks clean: one `otp_tokens` row, `consumedAt` set, `attempts` **0**. Nothing
records that the code was spent more than once, which is why this needed a measurement rather than a
log review — and it confirms that `OTP_MAX_VERIFY_ATTEMPTS` is no backstop, since
`incrementOtpAttempts` runs only on an _invalid_ code.

## 🔴 Two simultaneous requests are not enough, and the issue asks for two

#1018's reproduction request is _"two simultaneous `POST /auth/otp/verify` … a test that issues them
sequentially will pass against the defect and must not be the one written."_ Both halves are right,
and there is a third trap between them: **at n = 2 the race is not reliably winnable in-process.**

Written that way it reproduced three runs in a row, then failed four of the next five. A reproduction
worded exactly as the issue asks would have reported the defect **absent** about as often as present
— which is worse than no reproduction, because it reads as _checked, and the guard holds_.

So the tests use eight, and assert **more than one** rather than a number: the count is a property of
the machine, the claim is not. Stable 6 runs out of 6 after the change.

That is the general shape worth keeping: **a concurrency reproduction has to be calibrated, not
merely written.** The number of racers is a parameter of the experiment, and picking it from the
issue's prose rather than from a measurement produces a flaky test whose failure mode is a false
all-clear.

## The tests

`test/endpoint/auth/otp-verify-concurrency.test.ts` — 4 active, 1 skipped.

|           |                                                                                                                                   |
| --------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **R1** 🔴 | eight simultaneous verifies of a **brand-new** account mint several sessions; one `users` row; the token ends up looking consumed |
| **R2** 🔴 | eight simultaneous verifies of a **returning** account; every winner carries a session cookie and its own `refresh_tokens` row    |
| **R3**    | the control — the **same eight, one after another**, mint exactly one and refuse seven                                            |
| **R4**    | the `attempts` counter is still 0 after eight accepted presentations                                                              |
| **R5**    | `skip` — the acceptance test for the fix: one 200, seven ordinary `400 OTP_INVALID`, no session on any loser                      |

R3 is what makes R1 and R2 mean anything. Same account, same code, same eight presentations — only
the timing differs, and the answer changes completely. It is also, deliberately, the shape #1018 warns
against: it passes against the defect, so a suite containing only this shape reports single-use as
enforced. Keeping it in the same file puts the contrast where the next reader will see it.

`otp-verify.test.ts` S6 — _"a consumed code is single-use — replaying it issues no second session"_ —
is left exactly as it is. It is correct about replay and it passes against this defect, which is the
whole reason the new file exists beside it rather than replacing it.

## Not a lane file, and deliberately a new one

`test/endpoint/auth/` is L3 identity's area. This adds **one new file** rather than editing theirs, so
the single-writer rule holds — a new path cannot conflict. `docs/endpoints/scenarios/auth/POST_auth_otp_verify.md`
is L3's document and is **not** edited here; it should gain a line pointing at this file, and that is
the coordinator's or L3's to write.

## The fast check

Branched off `1702f4d8`, the current `main`.

```
npm run typecheck                      four tsconfigs, clean
npx vitest run test/endpoint/auth       22 files · 244 passed | 7 skipped (251)
npx vitest run test/endpoint/_meta/     21 files · 152 passed (152)
```

Six of the seven skips are pre-existing; the seventh is R5, the acceptance test for the fix.

The new file alone was run **six** further times on its own to confirm it is not flaky — 4 passed,
1 skipped, every time. The earlier two-request version was run five times and failed four of them,
which is the measurement behind the calibration note above.
