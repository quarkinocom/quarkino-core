## Summary

T33.5b — carry the organisation through the domain, backfilled to root so a single-organisation
instance is unaffected. The milestone's `effort:L` task and the one the rest of M33 was built toward.

## Scope

Five commits. Closes #146.

## Part 1 — the column

**The owner's answers moved ten models before a single column was written.** Asked deliberately at
that point, because reversing a classification after the columns exist is a data migration rather
than a line edit. Answered 2026-08-24: this instance is **one shop whose organisations own content**,
not a marketplace of sellers.

So everything money-shaped is instance-wide — `Wallet` and its deposits, holds and ledger;
`CustomerGroup`, `UserCustomerGroup`, `PriceList`; `Menu`, `MenuItem`; `NewsletterSubscriber`. The
migration went from 31 tables to **15**, and a test pins all ten by name so a silent revert is
impossible.

`AuditLog` needed a third shape the ACs did not anticipate: **instance-owned, and carrying a column
anyway.** The distinction is load-bearing rather than decorative — a SCOPING column narrows a read by
the acting context and this one must never do that, or a tenant could filter itself out of the
instance's own audit. `scopingColumns()` and `modelsNeedingColumn()` are therefore two different
lists, and a test asserts `AuditLog` is in one and not the other.

### AC1 forced a decision I had got wrong

I first added the columns with **no** model-level default, on the argument that a writer should SAY
which organisation a row belongs to. That produced **274 type errors across ~105 test files** — and
AC1 requires "the pre-existing suite passes **unmodified**", which a defaultless column makes
impossible.

AC1 was right and I was over-engineering. On a one-shop instance the value a write means when it does
not say IS the instance. What catches a genuinely wrong write is not the column — it is the scope
helper and the leakage matrix, which are the rest of this task.

Three tables deliberately keep **no** default: `memberships`, `organization_invitations` and
`entry_field_claims` name their organisation as their SUBJECT. A membership in "the instance by
default" is not a membership.

### Verified on a populated database, not a fresh one

A fresh `migrate deploy` proves nothing about AC1. So: deploy every migration except this one, insert
an entry, a cart and an audit row as they existed before the column, then deploy it. All three land
in `org_root` and the foreign keys validate against the real root row.

## Part 2 — the helper gained an axis

`Scope` answers "whose record is this". `OrgScope` answers "which organisation is it in". Two enums,
because collapsing them makes `own` ambiguous the moment a second organisation exists.

`own_org` is the **default**, and that is the security property: a grant that says nothing about
organisations reaches only the acting one. Widening has to be written down, which is what the
`:all_orgs` suffix is — expressible per resource, visible in the permission matrix, and never
reachable by wildcard for a developer-tier resource.

`scopedQuery` returns both narrowings ANDed, so a caller cannot apply one and forget the other.

## AC2 — a matrix, generated from the list

One case per scoped model, driven by `scopingColumns()`. Fifteen hand-written cases would prove
fifteen models and say nothing about the sixteenth, and the sixteenth is the one that leaks.

Each case puts a row in A and a row in B against the **real** table, then checks an A-scoped read
neither returns nor **counts** B's. The count matters as much as the list: a `total` computed without
the narrowing is exactly the leak #531 fixed for settings. A second case per model asserts the
unnarrowed read DOES see both — otherwise the first passes because nothing was there.

`EntryFieldClaim` puts the same `(fieldKey, value)` in both organisations, so the matrix proves
T33.5a's re-key at the same time.

## AC3 — a cross-organisation READ is audited

Every other entry in the audit vocabulary records a write. This one records a read, and the asymmetry
is the point: a cross-organisation read is the one power on this surface that leaves no other trace.
The rows are unchanged and the response looks like any other list.

Recorded only when the grant **changed** the answer — a holder acting at root reads what they would
have read anyway, so those stay out rather than filling the log with entries that describe nothing.

## AC4 — plans, with the counterfactual

50 000 entries and 50 000 orders, a tenth in a second organisation, `ANALYZE`d. Every narrowed read
uses the new index.

The section that makes that mean something is the last one: with the index dropped, the same query
falls from a **2.5 ms bitmap index scan to a 7.9 ms sequential scan discarding 45 000 rows by
filter**. The narrowing is a correctness fix, and a correctness fix that turns every admin list into
a full scan is a performance regression nobody attributes to it six months later.

Recorded in `docs/endpoints/perf/T33.5b-organization-column-plans.md`.

## AC5 — met literally, after two corrections

The meta-test asserts the list of unnarrowed reads is **empty**. Getting there took two admissions:

**My first rule was too weak.** `ORG_AWARE` matched `organizationId` anywhere in the function, so a
read could add an unused `organizationId?: string` and pass — precisely the "a parameter is not a
control" defect T33.3c needed a second rule to catch, rebuilt. It now requires the helper, with a
fixture pinning the param-only shape. Tightening it **raised** the count 79 → 81 before anything
else; that is the rule getting honest.

**"Route all 79" was the wrong goal.** Fifty-two must NOT narrow, and now say why: reads addressed by
something stronger (a guest cart by an unguessable token, a guest order by number-plus-email),
uniqueness pre-checks (`nextOrderNumber`, `findAssetByChecksum` — and `hasRecentDuplicate`, where
narrowing would make the same spam postable once per organisation), the public storefront, and
hydration for ids an already-narrowed query produced.

Seventeen admin reads were then routed through the helper. The count went 81 → 28 → **0**.

### Two things the compiler found that were not on any list

**The nav badge cache was keyed without the organisation.** Narrowing the counts would have been
correct and Redis would have quietly undone it — one tenant's pending count served to another for
thirty seconds.

**Write-time asset validation was unnarrowed.** `validationCtx` was a module constant, so
`resolveAssetKinds` saw every organisation's assets and an admin could attach another tenant's asset
id to an entry. Built per call now, so that write is REFUSED rather than validated and rendered
later.

## Verification

| Regression                                 | Fails                                  |
| ------------------------------------------ | -------------------------------------- |
| Remove the organisation narrowing          | all 15 matrix cases                    |
| A scoped model in the list with no factory | the completeness check, naming it      |
| A NEW unnarrowed read                      | the meta-test, naming the function     |
| A stale exemption                          | the staleness check, naming the key    |
| The index dropped                          | 2.5 ms → 7.9 ms, 45 000 rows by filter |

`380 files / 2983 tests green at TEST_WORKERS=4.` Typecheck (including `test/`), lint, prettier,
endpoint inventory and the input-bounds ratchet all clean.

## Note for the reviewer

One near-miss worth knowing: `spec-admin.service.ts` imports a **different** `listFormsPage` — the
one over `SpecForm`, which is an instance-wide template. I narrowed it before noticing and reverted.
The two functions share a name and nothing else.
