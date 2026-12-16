# R5-B — M50, Money Traceability & Order Effects

**Read `docs/milestones/R5-shared-lane-contract.md` first.** It carries your block allocation, the registry map, the sabotage rules and the green gate. This file carries only what is yours.

**Your bundle block is `T30.130`–`T30.134`**, corrected on 2026-09-02 — the original `125`–`129`
was already spent by M43's tail. The stale `126`–`129` reservation has been retired on `main`, so
`130` is genuinely the next free id.

## What this milestone is

Two defects this project has already paid for were both the same shape: **money moved and left no
record of the attempt.** #573 (concurrent refunds paying the provider twice) and #665 (a claim refund
never counted against its order — €160 out of a €100 order, sequentially, no concurrency at all).
Both are closed. Neither left behind the thing that would have made them visible on the day rather
than months later.

This milestone builds that thing, and the same shape one level up: an order's **side effects** become
records that can be read back rather than assumptions.

| issue    | title                                                                                    | effort      |
| -------- | ---------------------------------------------------------------------------------------- | ----------- |
| **#667** | Record refund attempts, so a failed or indeterminate refund leaves a trace               | M           |
| **#285** | An effect ledger instead of effect flags                                                 | M           |
| **#552** | Two shipped capability-grant migrations insert blind and fail on a truncated roles table | S · **bug** |
| **#278** | Order close and reopen as an accounting boundary                                         | M           |
| **#284** | Releasing a coupon redemption                                                            | S           |
| **#280** | Handover record                                                                          | S           |
| **#229** | Timeline as the customer-facing order tracker                                            | M           |

Every one already carries numbered acceptance criteria and a task-specific DoD. Do not re-derive
them.

## Suggested order, and why

**#552 first.** It is a bug, it is small, and it fails migrations on an empty database — which is the
state every other lane's fresh test database starts in. Fixing it first means nobody in this round
trips on it. It also unblocks the pattern: every capability you register later in this milestone
(#278's reopen, #284's release) must not insert blind either, and #552 is where you write down the
safe pattern for all of them.

**#667 and #285 next**, because they are the milestone's reason for existing and because #280 and
#278 both want to record themselves as effect runs once #285 exists.

**#229 last.** It deletes the four hardcoded storefront stages, and you want the timeline carrying
everything the earlier tasks add before you make it the only source.

## Owner decision, already taken — #278's close window

> «می‌تونه توی قوانین روش که روی کانتنت تایپ پیاده‌سازی کردیم مدت به روز رو از یک ستینگ بگیره»

**Close is manual, plus an automatic sweep, and the window in days comes from a `Setting` —** the
same mechanism the content-type rules use, not a constant and not an environment variable.

Concretely: a key in the commerce settings group, read through the existing
`src/services/settings/commerce-settings.ts` pattern, and therefore **overridable per organisation**
through `OrganizationSetting` for free — which is the property that makes it right for a white-label
product. Default 90 days; an unset or zero value means manual-only, and that must be a tested branch
rather than a crash.

The reason the automatic half is not optional: without it nobody closes anything and the boundary
exists on paper only.

The fiscal-period variant was considered and declined — it would import a concept of an accounting
period the system does not have.

## Things that will bite

- **AC 3 of #278 is the one most likely to be got wrong: a closed order can still be refunded.**
  Closing is an **editing** boundary, not a money boundary. A closed order still owes its customer
  whatever it owes them. Test it explicitly.
- **#285's whole value rests on one property**: the ledger row is written in the **same transaction**
  as the effect's own write. A committed effect can never lack its row; a rolled-back one can never
  have one. Verify it with the `sum(xmin)` + `count(*)` snapshot, and sabotage it by moving the write
  outside the transaction.
- **#667 AC 9 is an invariant, not a unit test**: the sum of `SUCCEEDED` attempt amounts equals
  `Order.refundedCents`, for every order. The ledger and the running total may never disagree. That
  assertion is the whole point of building it.
- **#284's concurrency test must genuinely race.** A sequential loop passes here for the wrong
  reason — #573 was exactly that shape. Race the smallest unit that carries the property, with a
  barrier that observes the database, not `Promise.all` over two service calls.
- **#229's projection is an ALLOW-LIST of event kinds, never a denylist.** A new internal event added
  by some future milestone must be invisible to a customer by default. The test that proves it
  registers an unknown event kind and asserts it does not surface.
- **#229 deletes the four old stages in the same MR.** Shipping both is the failure mode.
- `src/services/order/workflow/effect-registry.ts` and `effects.ts` are where #285 hangs off. The
  ledger write belongs on the registry's **execution path**, so a new effect is recorded with no work
  at its call site — and a structural test asserts no effect writes its own row.

## Registry reminders specific to you

`OrderRefundAttempt` and `OrderEffectRun` are new models. Both need the full checklist:
`scoped-tables.ts`, `personal-data.ts` (state the classification even when the answer is "none"),
`retention/policy.ts`, and a **row factory** in `organization-leakage-matrix.test.ts` if
`scopingColumns()` yields them.

`OrderRefundAttempt`'s retention is not the default: it is **financial evidence** and outlives the
order's other satellites. Say for how long and why, in the doc comment.

🔒 `OrderRefundAttempt` carries no card data, no PAN fragment and no gateway credential. Assert the
stored columns against that list.

#280's `handedOverTo` is a person's name and therefore personal data — classified, exportable,
erasable, and on the never-send list for external providers.

## Start

`/do-milestone M50` — breakdown first, into `docs/milestones/M50-money-traceability.md`, task ids
`T50.n`. Present the breakdown and wait for approval before writing feature code.
