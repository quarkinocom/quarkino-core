# R6-D — M68, Round-5 Correctness Tail

**Read `docs/milestones/lane-contract.md` and `docs/milestones/R6-round.md` first.**

## What this milestone is, and why it exists as its own lane

Four defects that round 5 **found and deliberately did not fix.** Not oversights — each was reported
rather than absorbed, and in every case for the same reason: fixing it inside the milestone that
found it would have buried a behaviour change in a merge request where no reviewer would be looking
for it.

M50 stated the boundary better than any rule written for it:

> #685 crossed into files two other lanes were editing and changed a stored column on the claims
> surface. **A claims behaviour change inside a money-traceability MR is where no reviewer would
> look.** The `captureChange` omission went the other way for the same reason: one file, my own
> milestone's code, obviously correct — so it rode along.

This lane is where the first kind lands.

| issue    |        | what is wrong                                                                                  |
| -------- | ------ | ---------------------------------------------------------------------------------------------- |
| **#677** | high   | A refund cannot record the gateway's own reference, so the attempt ledger cannot be reconciled |
| **#678** | high   | An indeterminate refund holds its claim forever, with no operator path out                     |
| **#686** | high   | The metered-spend alert sums minor units across currencies                                     |
| **#681** | medium | `notify()` sends push to an email address                                                      |

## Suggested order

**#678 and #677 together, in that order.** They are the same subject from two sides — money that left
the building and cannot be accounted for — and #678 is the one with a customer on the end of it.

**#686 next.** It is small, and it is the control the owner's uncapped spend policy depends on.

**#681 last.** It is latent: no event declares `push` today, so nothing is broken until somebody
declares one. Fix it before that happens, not after.

## The through-line, and it is worth stating in the MR

**Three of these four are cases where the system already believes something it cannot prove.**

- The refund ledger records an attempt with no gateway reference, so a reconciliation against the
  provider's statement is by amount and timestamp — the matching that fails on the day an order has
  two refunds of the same amount.
- A held `ERROR` claim keeps money out of the refundable total **permanently**, and the product has
  no way to resolve it. `#673`'s shape one subsystem over: a state nobody chose to be a resting
  state.
- The spend alert compares a number that is not money in any currency against a threshold of the
  same kind.

M50's own framing of the invariant applies to all three: **a total can be a specification or a
detector, and the two are compatible only if you say which one you are using it as.**

## Things that will bite

**#678 is the one with a design decision in it, and it is not obvious.** An `ERROR` attempt means
_we never heard back_, and D50.15 chose deliberately not to release its claim — releasing money that
may already be in flight is #573 by another road. So the operator path must not simply release. It
must let somebody **record what they found out from the provider**, with who decided and on what
evidence, and the resulting state must be distinguishable from one the system determined itself.

**#677 widens the `PaymentProvider` port, which every provider implements.** The port change must not
be additive-with-a-default in a way that lets a provider silently return nothing — and a gateway that
genuinely issues no reference must be able to say so without lying. **Null must not mean two things**:
_not supported_ and _not answered yet_ are different facts and the ledger has to keep them apart.

**#686's fix must not quietly bend the alarm to match the report.** M51 published
`meta.alertBasisMinor` beside a properly converted column precisely so the report is _truthful about
the alarm being wrong_ rather than disagreeing with it silently. After the fix the two should agree
**because both are right** — and `meta.alertBasisNote` should then be removed, because a field that
exists to warn about a defect must not outlive it.

**#681's root cause is a declaration that was never made.** A channel does not say whether it
addresses a **user** or an **address**; `notify()` infers it from a ternary. Fix the declaration and
let a structural test refuse a channel that omits it — correcting the ternary alone leaves the next
channel to make the same mistake.

## Registries

`OrderRefundAttempt` gains a column (#677) and possibly a state (#678). It is already classified
`holds: "personal"` with `export: "full"` and rendered in the bundle, so **check
`test/integration/export-bundle.test.ts` after any column change** — a new field on a rendered model
is a disclosure decision.

Per the lane contract's two-direction rule: `holds: "personal"` + `full`/`summary` **must** appear in
`SECTION_OF`; `holds: "personal"` + `none` **must not**.

**Run `test/endpoint/_meta/` at the end of every task that writes a tracked model**, not only one that
adds an endpoint. That block is where the M50 lane's only shipped defect was caught, one commit late.

## Start

`/do-milestone M68` — breakdown into `docs/milestones/M68-correctness-tail.md`, task ids `T68.n`.
Present it and wait for approval. It is four issues; if the breakdown comes out longer than the work,
say so and cut it.
