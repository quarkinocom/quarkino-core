# T30.87 — Operator judgement at the order desk

Closes #567

Nine endpoints, and every one of them replaces something the shop **published** with something a
person **decided**: a discount nobody advertised, a price frozen against the catalogue, a date that
is not today, a customer who will hear nothing. Scenario documents under
`docs/endpoints/scenarios/admin-orders/`, tests in
`test/endpoint/admin/order-desk-judgement.test.ts`.

## The finding of this bundle is one shape, measured three times

M39 left about forty-six scenarios on this surface across four files. Most of the eleven acceptance
criteria are asserted there and are referenced rather than rewritten. But **three** of them are
asserted by tests that name the property and check something adjacent to it — and this time that is
not an argument, it is three sabotages with the existing suite's own numbers beside mine.

| Sabotage                                                     | The existing M39 test                         | This bundle                                                     |
| ------------------------------------------------------------ | --------------------------------------------- | --------------------------------------------------------------- |
| suppression special-cased to the `settle_payment` transition | `order-desk-provenance.test.ts` **8/8 green** | **red** — `order.handed_to_courier` and `order.shipped` escaped |
| the backdate audit drops its `to` field                      | `order-desk-provenance.test.ts` **8/8 green** | **red** — the key is absent                                     |
| the **cart** side of the coupon evaluator halves its subject | `order-desk-shipping.test.ts` **green**       | **red** — _desk 13700 against cart 6850_                        |

The third is the sharpest, because the existing scenario's **title** is _"a coupon at the desk takes
off exactly what it takes off a cart"_ and no cart appears in it. It applies a 10% code to a 100000
draft and asserts the discount is 10000, which is arithmetic. The property in the title is a
comparison, and the comparison was not being made.

**The shape, stated once:** a criterion usually names a rule **and** a place the rule lives. A test
that checks the rule fired passes against the rule living in the wrong place, and the wrong place is
only wrong later — on the transition somebody adds next year, on the second edit of a date, on the
surface that was not in the room. All three tests above are correct about today and blind to the
change the criterion exists to survive.

## 🔴 Defect filed — #1020, medium

**A free line with no `quantity` answers 500, and the same missing default sits in the spend bound.**

`draftOrderFreeLineBodySchema` declares `quantity` optional with no default, so the body is valid and
reaches the handler. `Math.max(1, undefined)` is `NaN`, and Prisma refuses it for an `Int` column.
The `?? 1` is present at both sibling sites — the draft-create path three hundred lines up, and
`order-edit.service.ts` one file over — and missing at both free-line sites.

**Not fixed here, and the reason is the second site.** `assertWithinFreeLineBounds` computes the line
total the same way, and `NaN > bound` is always false. It is not exploitable today: with the quantity
absent the intended total is the unit price, the unit bound subsumes the total bound at the default
values, and the request 500s before anything is written. But a shop may set a total bound **below**
its unit bound, and then `overTotal` is the only check that would fire. **Fixing the visible site
alone converts a 500 into a silent bound bypass.** Both or neither, and this is the discretionary
spend control.

The scenario asserting the correct behaviour is skipped and links the issue. Every other free-line
scenario passes an explicit `quantity` with a comment pointing at it, so they test the free line
rather than the defect.

## 🔴 A premise assertion that fired twice on one scenario, and was right both times

AC5 asks that a free line is taxed by the same place-of-supply rules as a catalogue line **of the same
kind**, per treatment. The scenario composes two drafts differing only in destination and asserts the
free line and the catalogue line agree about each — with a premise assertion that the two
destinations are **genuinely taxed differently**, or the comparison is satisfied by both being the
same.

It fired twice:

- the shop had no `tax_origin_country`, so the place-of-supply rules read the origin **as** the
  destination and every cross-border sale composed as domestic;
- and the first draft compared **SERVICE** lines, where the European rule puts the place of supply at
  the **supplier's** country. A service is taxed in Italy wherever it is sold, so a destination
  comparison on one can never move.

The second is why the criterion says _a catalogue line of the same kind_, and neither would have
announced itself: both produce two equal numbers and a green comparison.

## What I looked for and did not find

AC10's claim that suppression is "enforced in the notify effect rather than at each caller" is true
for the order workflow and **not** true of the promise as a whole. Counted across the codebase, _this
customer hears nothing about this order_ rests on **four** independent checks in three subsystems —
the workflow effect, the order-edit notifier, the claims workflow, and the reminder sweep.

All four are correct. I read every `notify` call that names an `orderNumber`; the two that do not test
suppression are both ops audiences and correctly so. **Nothing filed, because nothing is broken.**

What is worth recording is the structure, and it is in the scenario document: **a promise enforced in
four places is a promise the fifth path does not inherit.** The comment claiming a single enforcement
point is the thing most likely to persuade the author of that fifth path that they need not think
about it.

## Sabotage log

| Sabotage                                    | Reddened                                                            |
| ------------------------------------------- | ------------------------------------------------------------------- |
| suppression special-cased to one transition | the multi-transition scenario, naming both escapes                  |
| the backdate audit drops `to`               | the from-and-to scenario                                            |
| `assertTaxClassApplies` removed             | the unrated-class scenario — it answers **201** and writes the line |
| the desk's coupon subject priced at 1       | the cart-versus-desk comparison, at _desk 0 against cart 13700_     |
| the **cart's** coupon subject halved        | the same comparison, at _desk 13700 against cart 6850_              |

The last two are one experiment in two directions, and they settle whether the existing assertion and
mine are redundant: breaking the **desk** reddens both, breaking the **cart** reddens only mine. They
are complementary — the existing one pins an absolute number and catches a change in the shared
evaluator that moves both sides together; mine catches a divergence that moves one. Same conclusion
the hold list reached in T30.86, by the same method.

## Checks

| Command                                         | Result                                               |
| ----------------------------------------------- | ---------------------------------------------------- |
| `npm run typecheck`                             | clean                                                |
| `npx vitest run test/endpoint/admin`            | 3245 passed · 123 skipped · **3368** total · 277.26s |
| `npx vitest run test/endpoint/_meta/`           | 21 files · 146 passed                                |
| `npx prettier --check` over this branch's files | clean, after formatting them                         |

Three parts, one command at a time, re-run after the rebase onto `51f508f1` rather than before it.

**The reconciliation is worth reading, because the first number looked wrong.** Pre-rebase the area
was 3058, so the base at `b7512caa` was **3015** — _lower_ than the 3029 this lane reported on T30.86,
which reads as tests disappearing. They did not: `b80e9d15`, the merge of this lane's **own** previous
bundle, is not an ancestor of `b7512caa`. This branch was cut from a main that predated its
predecessor landing. Base 2987 at `198b824f`, +28 from other lanes, = 3015, +43 here = **3058**.

Post-rebase the base is **3325** and `b80e9d15` is in it, so the lane's own 42 have come back plus 268
from elsewhere: 3325 + 43 = **3368**.

A falling total had an innocent explanation, and the only way to know that was to ask **which merges
were in the base**, not which number was bigger.

**And the formatting check was run immediately before the push, not before the rebase.** It found
eleven of this branch's own files unformatted — the markdown tables. Another lane inherited
prettier-dirty files today by running the check before rebasing, and the check had honestly passed at
the time. Same discipline as the ancestor test: the state you verified is only the state you push if
nothing moved in between.

`perf: pending` in every front-matter. No benchmarks.

## The gate-8 defect this branch carried, and the half of it that is not mine

`gen:inventory:check` stopped the round's gate. Three of this branch's scenario documents wrote

```yaml
dependsOn: [PUT /admin/orders/drafts/{id}/adjustment]
```

and inside a YAML **flow sequence** a `{` opens a mapping, so the front-matter did not parse and the
generator threw. Quoting the three paths fixes it. I swept all 674 documents on the branch for the
shape rather than fixing the three the error named — exactly three, all from this bundle's commit.

Worth stating as a rule, because the failure is silent up to the moment it is fatal: **a `dependsOn`
path containing `{}` must be quoted.** Nine of this bundle's documents reference path-parameter
endpoints and six happened to be written as block sequences, where the brace is harmless. The three
that were inline were not a different decision — they were a different day.

**The second half is the interesting one, and the reason nothing is regenerated here.** With the
parse fixed, `--check` still fails, because the committed artifacts have drifted. I regenerated to
see what the drift was, and after rebasing onto `12c2e3f6` the diff touched thirty-two rows — and
**not one of them was this bundle's**. They belong to `/inventory/verify/{serial}`, the waitlist and
warranty routes, `/admin/claims/*` and `/admin/inventory/*`: the two bundles that merged today.

So the drift is not something a branch can fix. Two lanes merged documents without a regeneration
following them, `main` is stale on its own contents right now, and a snapshot taken here would be
stale again at the next merge while adding a conflict surface on three generated files for whichever
lane regenerates next. Rule 1 of the lane contract already says this: the derived artifacts are
regenerated on `main` after each batch, by the coordinator, and never edited in a lane.

The regeneration was therefore **dropped from this branch**, not committed. What the branch carries is
the parse fix, which is the part that was mine and the part that was a crash rather than a diff.

That distinction is the finding: `gen:inventory:check` conflates **a document the generator cannot
read** with **an artifact nobody has rebuilt**. The first is a lane's defect and blocks at the lane.
The second is a merge-cadence gap and can only be closed on `main`. They arrive as the same red line,
and the first fix looks like it should have been enough.
