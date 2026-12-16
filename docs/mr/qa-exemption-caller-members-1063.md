# An exemption that rests on its callers pins them

Closes #1063

`DELIBERATELY_UNSCOPED` holds 102 entries, each exempting a repository read from the
organisation-scoping rule with a prose justification, and **nothing checked the prose**. This
makes the checkable half checkable.

## The finding this implements

Four entries justified themselves by counting callers. Three had drifted:

| entry                                 | the claim                                                                                   | measured       |             |
| ------------------------------------- | ------------------------------------------------------------------------------------------- | -------------- | ----------- |
| `form.repository.ts → findFormById`   | "one caller"                                                                                | **1**          | ✅ accurate |
| `order.repository.ts → findOrderById` | "eleven callers … all of which act as the system or as the buyer, never as an organisation" | **19 modules** | ❌ #1052    |
| `entry.repository.ts → findEntryById` | "ten callers, most of them public or internal"                                              | **17 modules** | ❌ #1062    |
| `asset.repository.ts → findAssetById` | "ten callers across SEO, album download, public profiles and the back office"               | **13 modules** | ❌          |

🔴 **The one accurate entry is the one that was rewritten when its defect was fixed** — #846
replaced the admin reads with `findFormByIdForOrg` and rewrote the justification in the same
change. Every claim untouched since authoring had drifted. So the problem is not that some
entries are stale: **these justifications are only ever correct on the day they are written**,
and correcting the three would buy nothing but time.

## What this adds

`EXEMPTION_CALLERS` pins the calling **modules** of every exemption whose reason is about who
calls it, and three assertions:

| assertion                                            | what it stops                                                       |
| ---------------------------------------------------- | ------------------------------------------------------------------- |
| still has exactly the callers it was pinned with     | a caller added to an exempted read — the event the prose cannot see |
| pins every exemption whose reason counts its callers | the _next_ decaying claim, written tomorrow                         |
| pins nothing that is not exempted                    | a pin outliving the exemption it describes                          |

Members, not a number, for the reason a pinned count always wants: a number survives a swap and
a membership does not.

**The second assertion found a fifth entry on its first run** —
`form-submission.repository.ts → countSubmissionsForForm`, "one caller: `removeForm`, which has
already resolved the form inside its own organisation" — which the audit had missed. Its count
is right; it is now pinned, so a second caller fails.

## 🔴 The resolver is keyed by module, not by name — and that is proved, not asserted

Two repositories export `findFormById`: `form.repository.ts` querying `Form`, which is
organisation-scoped, and `spec.repository.ts` querying `SpecForm`, which is declared `global_`.
A name-keyed count attributes one's callers to the other, and **#1063's own audit made exactly
that mistake** before catching it — three lines from an entry in this very map recording a
previous instance of it:

> 🔴 This entry used to read "six callers including the public spec read and the shipping
> delivery-window service." **Every word of it was true about a DIFFERENT function.**

So the instrument resolves the **import**. Both directions are proved:

| sabotage                                                                    | result                                                                  |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| a new caller of `findAssetById` added to `seo/canonical.service.ts`         | **fails**, naming `src/services/seo/canonical.service.ts` under `added` |
| a new caller of the **same-named** `findFormById` from `spec.repository.ts` | **passes** — the `form.repository.ts` pin is undisturbed                |

The second is the one worth having. A name-keyed implementation passes the first test too; only
the second tells them apart, and it is the control for the error that produced this issue.

Sabotages were applied at anchors asserted unique first and restored with
`git checkout -- src/services/seo/canonical.service.ts`, with `git status --short src/` reporting
zero afterwards rather than the restore being assumed.

## What it deliberately does not do

**Stated in the map, not just here.** Most entries justify themselves by the _nature_ of a call —
"the caller's own cart", "a public storefront read", "acts as the system". That is a human
judgement about intent, no assertion settles it, and it is precisely the claim that failed on
`findOrderById`, whose callers stayed callers and stopped acting as the system. Those entries are
unpinned on purpose, and the docblock says that **their being unpinned is not evidence that they
were checked** — an exemption that admits it rests on judgement is worth more than one that looks
mechanical and is not.

The caller scan sees a **direct named import**. A caller reaching a function through a re-export,
a namespace import or a dynamic import is invisible to it, so the pinned lists are a floor. Stated
in the code rather than discovered later.

## Two entries are disputed, and this MR does not settle them

`findEntryById` (#1062) and `findOrderById` (#1052) are both exempted and both carry a confirmed
cross-organisation read. Their justifications now say so. **The pin records who calls a function,
not that calling it is right** — removing an exemption is a fix and belongs with those issues, not
here, and removing one now would redden the registry for a reason unrelated to this change.

## Follow-up filed rather than built: #1065

The second class #1063 found — an exemption naming an admin caller with no compensating control,
two of them confirmed exploitable — is not covered by anything here, and needed no drift to be
wrong. A keyword classifier over the justification would have flagged all six entries that mention
an operator, and **four of those six are fine**; a rule with that false-positive rate inside a
fail-closed registry teaches people to work around it. #1065 records the two candidate structural
predicates instead.

## Verified

As printed:

```
typecheck                                    exit:0
lint                                         exit:0
prettier --check, this file                  exit:0

test/endpoint/_meta/   Test Files  21 passed (21)
                       Tests  155 passed (155)     exit:0
```

Three of those 155 are this change. `npm run gate` not run — the round splits it to the
coordinator. Not benchmarked.
