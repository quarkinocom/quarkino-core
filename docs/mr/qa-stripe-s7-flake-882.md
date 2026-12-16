# The Stripe race tests asserted an interleaving, and CI disagreed

Two assertions in `test/endpoint/webhooks/stripe.test.ts` (T30.22, my own) pinned the **exact counts**
a three-way webhook race happened to produce on the machine that wrote them. S7 has been failing
intermittently in CI ever since — and the failure is more interesting than the flake.

## What CI saw

```
FAIL test/endpoint/webhooks/stripe.test.ts
     > S7 200 — 🔴 the same race on an INVOICEABLE order is stopped by a constraint elsewhere (#882)
AssertionError: expectRowCount: orderEvent matching {"orderId":"…","type":"paid"} — expected 1, found 2
```

Pipelines **7161** and **7189**, on two different lanes' branches. Locally the same test passes: I
repeated the three-way race twelve times against fresh orders and got `1 paid event · 1 document ·
1 SUCCEEDED + 2 FAILED invoice runs · 2 notifications` every single time.

## Why that matters beyond a red pipeline

#882's own measurement says of the invoiceable row: _"Deterministic, 5 runs each way."_ **CI has
disproved that.** The `LegalDocument` unique constraint — the thing in another subsystem that
accidentally stops the duplicate settle — does not reliably roll the duplicate transition back. At
least one interleaving commits two `paid` events despite it.

That strengthens #882 rather than weakening it. The issue already says the constraint is not the code
being careful; this says it is not even a dependable accident. Noted on the issue.

## The change

Assert what survives every interleaving, and keep exact counts only where a **constraint** guarantees
them.

|                        | before    | after                                                                    |
| ---------------------- | --------- | ------------------------------------------------------------------------ |
| S6 `paid` events       | `toBe(3)` | `toBeGreaterThan(1)` — the defect is "more than one settle", not "three" |
| S6 notifications       | `toBe(6)` | `toBe(2 * paidEvents)`                                                   |
| S7 `paid` events       | `toBe(1)` | `toBeGreaterThan(0)`                                                     |
| S7 `legalDocument`     | `toBe(1)` | unchanged — a unique constraint guarantees this absolutely               |
| S7 failed invoice runs | `toBe(2)` | `toBeGreaterThan(0)` — more than one transition reached the effect       |
| S7 notifications       | `toBe(2)` | `toBe(2 * paidEvents)`                                                   |

Tying the notification count to the transition count is **stronger** than either number was on its
own: it says every settle that committed sent its pair — one confirmation to the customer, one to ops
— so dropping an email or running an extra transition fails it, and a different interleaving does not.

## Still a tripwire

Both tests exist to go red when #882 is fixed, so the loosening had to be checked against that, not
just against a green run. Applying the actual fix — claim the event id first, catch the unique
violation, then handle — in `stripe-webhook.controller.ts`:

```
counts: 2 failed | 11 passed (13)
RED: S6 200 — 🔴 a CONCURRENT redelivery settles the order three times (issue #882)
RED: S7 200 — 🔴 the same race on an INVOICEABLE order is stopped by a constraint elsewhere (#882)
```

Both still name the issue the moment it is fixed. Restored with `git checkout --` afterwards; no
source file is changed by this branch.

## The rule underneath

**A test that pins one interleaving of a race reports a machine, not a rule** — and its failure
lands on whatever branch happened to be building, which is where it will be diagnosed and where it
does not belong. Express the defect as the inequality that holds under every interleaving, tie
counts to each other rather than to constants, and keep an exact number only where something in the
database enforces it.

This is the same lesson as the #1018 reproduction in !265, from the other side: there, too few racers
made a defect look absent; here, an exact count made a machine look like a defect.

## The fast check

Branched off `93557d1c`, the current `main`.

```
npm run typecheck                          four tsconfigs, clean
npx vitest run test/endpoint/webhooks       4 files · 47 passed (47)
npx vitest run test/endpoint/_meta/        21 files · 152 passed (152)
```

`stripe.test.ts` alone was run four further times: 13 passed, every time.
