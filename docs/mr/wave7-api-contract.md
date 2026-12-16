## Summary

**What an endpoint declares versus what it answers.** This is the first wave whose defects are almost
all invisible from inside the process: the handler runs, the service is right, the database is right,
and the thing that reaches the client is not what the contract says it is. A caller generating from
the OpenAPI document gets a client that is wrong in ways no test in this repository was looking for —
a 400 that 425 operations answered and none declared, a `200` schema through which no property could
survive, a field the panel needs and the mapper drops.

Fifty-one issues, twenty-seven tasks, one per commit. Twelve decisions the breakdown left open were
delegated to me and are recorded in `docs/milestones/wave7-api-contract.md` §12, each with the option
that lost and — where measuring the code overturned my own recommendation — the measurement that did
it. Three of the twelve were decided against the breakdown's own recommendation after reading the
code, and two prior conclusions recorded in this repository turned out to be wrong; all five are
named in §12.

🔴 **The instruments came first, and they were the wave in miniature.** The conformance sweep could
not tell a response _documented_ from one _documented as nothing_; the pagination sweep counted a
nested array as a top-level one and carried an exemption map of 111 entries, some of which had never
been offenders. Repairing 425 declarations with a ruler known to be blind would have repaired nothing
anybody could prove, so phase 1 fixed the rulers and re-measured the population before phase 2 moved.

## Scope

**W7.1 – W7.26**, 30 commits on `wave7/api-contract` from `2473fce0` (the wave-6 merge) — 27
tasks, the breakdown, and two documentation commits.
Breakdown, acceptance criteria and the decision log: `docs/milestones/wave7-api-contract.md`.

```
phase 0  the two that are not contract questions        W7.1 – W7.2     (2 tasks, 2 issues)
phase 1  the instruments                                W7.3 – W7.4     (2 tasks, 4 issues)
phase 2  the declaration is short, or cannot be true    W7.5 – W7.8     (4 tasks, 11 issues)
phase 3  the schema and the payload                     W7.9 – W7.13    (5 tasks,  8 issues)
phase 4  the refusal vocabulary                         W7.14 – W7.19   (6 tasks, 12 issues)
phase 5  the rest, by surface                           W7.20 – W7.26   (7 tasks, 13 issues)
```

Closes #939 #894 #945 #897 #949 #845 #823 #876 #1035 #914 #969 #973 #994 #924 #1038 #992 #999 #1031
#921 #1042 #922 #887 #895 #912 #840 #1049 #866 #932 #859 #824 #833 #822 #954 #977 #968 #1026 #923
#941 #877 #913 #1015 #959 #961 #1012 #928 #929 #951 #1009 #1011 #947 #831.

**The population is 51, and neither number in the triage was it.** The triage table says 44; the live
`area::api-contract` label returns 59, of which 19 are not in the family and four of the family do not
carry the label. Six issues were added from the label sweep with a stated reason each, eleven excluded
with a stated reason each, and #945 was found mid-wave when its two recording scenarios turned red
under #894's fix. **The label is not the family, and neither is the family** — a defect reported twice
from two surfaces is counted twice by any population built from issue text.

## Key changes

### Phase 0 — the two that were not contract questions

#939 is a stored cross-site script served from the public navigation bar of every site on the
instance; #894 hands one signed-in account another's case documents. Putting a live 🔒 defect behind a
425-endpoint sweep because the sweep has more leverage is a trade this ordering refuses.

🔴 The href validator was the **fourth** copy of a question this codebase had already answered three
times, and #894's repair landed in `redeemDownloadToken`, which serves two routes — the second is
#945, filed separately by a different reporter.

### Phase 1 — the instruments

| instrument                  | was                                                                             | now                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `_conformance` (#897)       | a response with an empty schema counted as documented                           | documented-as-nothing is a finding, and the rule found twice the issues' count |
| the pagination sweep (#845) | counted a nested array as a top-level one; 111 exemptions, some never offenders | the narrowing the issue asked for was the wrong half — §12.4                   |

### Phase 2 — the declaration is short, or cannot be true

- **425 operations declared no 400** while answering one (#876). §6.1 recommended a shared helper;
  the measurement chose the guard as well — 425 had not fallen while the surface grew by five, so the
  omission was the default and only changing the default fixes it.
- **A status a route could not produce** (#992 #999 #1031 #921) and **a code naming a status other
  than its own** (#924 #1038) are the same defect facing opposite directions: one documents what
  cannot happen, the other answers what is not documented.
- 🔴 The statuses services throw were **derived** rather than spotted (#914 #969 #973 #994): four
  surfaces found by hand is a derivation waiting to be written, and the derivation found 80.

### Phase 3 — the schema and the payload

- **A success that could not serialise** (#1042): four endpoints answered 500 where they declared a
  2xx, for a release, because the response schema excluded every property the handler sent.
- **Four responses discarded what the service computed** (#895 #912 #840 #1049) — one mechanism, four
  shapes, all of them invisible from the handler, which is why four issues were filed instead of one.
- **`additionalProperties: true` at 43 roots** (#922): §6.2's option B — declare properties, with a
  registered reason where open-endedness is deliberate.
- **An entry id the caller cannot reach is a 404 on its sub-resources too** (#866) 🔒 — the census the
  acceptance criteria asked for found five more surfaces than the issue named.

### Phase 4 — the refusal vocabulary

One question — _what does a write answer when it names something unknown?_ — had four answers across
the surface. §6.3 settled it: **422 `VALIDATION_FAILED` with `details.fields.<field>` for a named
reference inside a body, 404 only for the addressed resource in the path**, because that is the only
option under which a panel can attach the error to the field the operator typed.

| task  | issue          | the refusal                                                                                             |
| ----- | -------------- | ------------------------------------------------------------------------------------------------------- |
| W7.14 | #932 #859 #824 | a word in a request body is a 422 with the field, never a 404                                           |
| W7.15 | #833 #822      | one envelope for every per-type field-config rejection, carrying the failing path                       |
| W7.16 | #954 #977      | one collision, one answer — a taken key is a 409; the census found six, two of them 500s nobody had hit |
| W7.17 | #968           | the catch-all stopped rewriting the refusal above it                                                    |
| W7.18 | #1026 #923     | an upload refusal states the real limit, and a truncated image is refused, not 500'd                    |
| W7.19 | #941 #1035     | a cap named in bytes counts bytes                                                                       |

### Phase 5 — the rest, by surface

- **W7.20** (#877 #913 #1015) — what a field definition may carry and what it may serve; three
  surfaces had kept the same rule three ways. A spec machine key is now unique per **form**, not per
  group, with a migration that refuses to run over existing collisions rather than resolving them.
- **W7.21** (#959 #961 #1012) — an entry slug the public router has taken is refused, and the
  filter-discovery route drops a 404 it could not emit. 🔴 The first derivation reserved a slug that
  collides with nothing: **a reservation that reserves too much is the same defect facing the other
  way.** §6.12's recommendation did not survive measuring the list.
- **W7.22** (#928 #929) — the public content router names the credential in its cache key, on the
  stored response, and its locale bound is shared rather than re-stated.
- **W7.23** (#951) — sorting a list stopped discarding its filters: the sort branch returned before
  the filter contract was resolved.
- **W7.24** (#1009 #1011) — a short link keeps its new target (a fallback the merge had made
  unreachable, against a prior conclusion in this repository that it "cannot be inferred correctly" —
  which had been measured one layer too late), and a click window has one end.
- **W7.25** (#947) — a bulk action records which records it touched. The comment justifying a
  three-count row claimed a per-record audit that does not exist: **a false comment is an alibi.**
- **W7.26** (#831) — an explicit `null` reaches the validator. 🔴 Wave 6 built `patchedValue` for
  exactly this and its registry was **green while carrying the defect**, because the sweep matched
  `?? existing.<column>` and the service writes `?? existing?.<column>`.

## Testing & verification

**The ten-command gate: 9 of 10, and the tenth is the label.** `TEST_WORKERS=4 npm run gate` on
2026-09-19:

| step                                                            | result                                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| typecheck · lint · build · format:check                         | ✓ — typecheck is four tsconfigs, lint is `--max-warnings=0`                                              |
| gen:inventory · gen:bundles · gen:collection · gen:index checks | ✓ — the generated documents match the tree                                                               |
| `spec:diff`                                                     | ✗ **by design** — _"68 breaking changes. If they are intended, label the merge request breaking-change"_ |
| test                                                            | ✓ **1 118 files · 14 718 passed · 32 skipped**, from 14 468 at the wave-6 merge                          |

`spec:diff` exits non-zero whenever a branch breaks the contract; that is the signal asking for the
label, not a defect. Its **six "unclassified"** rows — four coupon-rulebook operations and two
report-schedule ones — were read by hand and are each already written up in `docs/api-versioning.md`
(the emptied JSON bags under #897 · #949, and the report-schedule descriptions under #992 et al.).

Every task also ran `spec:diff` against `origin/main` as it landed, and `npm run build` before every
conformance run — that sweep reads the BUILT app, not the tree.

Every new guard in this wave was **sabotage-verified**: the repair reverted, the guard watched to
fail, the repair restored. Where a sabotage left a guard green, that is recorded as a bound in the
guard's own header rather than discovered later — W7.25's census reads source, so it sees a field
written and not populated, and the behavioural scenarios that cover the other half are named there.

## Behavior / compatibility

🔴 **Breaking.** `spec:diff` against `origin/main` reports **68** breaking changes on this branch,
and every one of them is classified in `docs/api-versioning.md` with its before, its after, who it
can break, and whether a client exists (as of 2026-09-19, nothing consumes this API). The bulk of them are refusals moving to the status and envelope the rest of the surface already
used — a 404 becoming a 422 that names the field, a 500 becoming the refusal it always should have
been — plus four responses that now carry what the service had computed all along.

## Migrations & ops

One migration: `20260919100000_spec_key_unique_per_form`. It **raises before altering anything** if
the instance holds spec keys that collide under the new per-form uniqueness, listing them, rather
than picking a winner. Nothing else to run; no config or env changes.

## Security 🔒

- **#939** — a stored XSS served from the public navigation bar of every site on the instance.
- **#894 / #945** — a download token that did not check its caller, on two routes.
- **#866** — an entry id the caller cannot reach is now a 404 on its sub-resources, so an
  unauthorised id cannot be confirmed by the shape of the refusal.

## Reviewer guide

Start with `docs/milestones/wave7-api-contract.md` §12 — one entry per task, each naming the decision
taken, the option that lost and what the measurement changed. Then:

1. `test/endpoint/_meta/` — the guards are where this wave's leverage is; each one's header states
   what it cannot see.
2. `docs/api-versioning.md` — the 68 rows, in wave order.
3. `src/utils/patch.ts` and `test/endpoint/_meta/patch-null-clears.test.ts` — the smallest complete
   example of the wave's recurring shape: a rule, a registry of the survivors, and a widening that
   found the defect the rule had been written for.

## Refs

Closes the 51 issues listed under **Scope**. Breakdown: `docs/milestones/wave7-api-contract.md`.
Recurring shapes: `docs/milestones/lane-contract.md`.

## Checklist

- [x] All ACs met / DoD passed — each task's §12 entry states which, and where an AC's literal
      wording was answered differently by the code (W7.25 AC4, W7.26 AC2 and AC3), the reading is
      recorded rather than the AC quietly reinterpreted.
- [x] Gate: 9 of 10. `spec:diff` fails by design on 68 intended breaking changes and asks for the
      `breaking-change` label; every other step is green, tests 14 718.
- [x] Docs + OpenAPI + memory updated — `docs/api-versioning.md`, the scenario documents, the
      generated inventory/bundles/collection/index, `docs/milestones/lane-contract.md`.
- [x] No AI attribution anywhere — commits, code, comments, issues, this body. The author is the
      owner.
