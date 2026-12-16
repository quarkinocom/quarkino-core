# R5-A — M49, List Contract Completeness & API Governance

**Read `docs/milestones/R5-shared-lane-contract.md` first.** It carries your block allocation, the registry map, the sabotage rules and the green gate. This file carries only what is yours.

**You are allocated no bundle block.** The original `120`–`124` was already spent, and you add no
endpoints, so there is nothing to reserve and nothing to record — you found this yourself, and the
shared contract now carries the correction and the reason.

## What this milestone is

`src/utils/list-query.ts` is already the one place a list's sort and date ranges are declared, and it
already produces a single `where` for both the rows and the count. Two things it does not yet carry:
**which rows** (an id set) and **whose rows** (creator and owner). Both belong in the same contract
for the same reason sort does — a contract declared once is consumed twice, by the route's schema and
by the resolver, and two sources of truth is how an OpenAPI document advertises a filter the runtime
ignores.

The other half of the milestone is governance: the gates that stop the contract drifting.

| issue    | title                                                             | effort |
| -------- | ----------------------------------------------------------------- | ------ |
| **#558** | An id-set filter on every list: `ids` and `notIds`                | S      |
| **#560** | Filter by creator and owner, as a choice rather than only a scope | M      |
| **#561** | Sparse fieldsets — a **spike**, deliverable is a decision         | S      |
| **#21**  | OpenAPI breaking-change gate                                      | S      |
| **#25**  | Generated API collection                                          | S      |
| **#26**  | Rate-limit policy audit                                           | S      |

Every one already carries numbered acceptance criteria and a task-specific Definition of Done. Do not
re-derive them; break each into sub-tasks under the criteria that are there.

## 🔴 You merge LAST of the three lanes. This is not negotiable and it is not a delay.

Two of your tasks add **rules that constrain code the other two lanes are writing right now**:

- **#21** fails a merge request whose generated spec breaks the contract.
- **#26** requires every endpoint to declare a rate-limit tier.

M50 and M51 are both adding endpoints. If your gate merges first, they go red for something they
could not have known about — which is exactly the failure that cost a cycle on 2026-09-02.

So your **final task, after the coordinator tells you the other two have landed**, is: rebase onto
`main`, bring every endpoint that arrived during the round into the tier declarations, re-run the
breaking-change gate against the settled spec, and only then open the MR. Budget for it — it is
real work, not a formality.

Until then, build and commit normally. Do not wait.

## The tier vocabulary, fixed here so the other lanes can be told it

Keep it small. A per-endpoint bespoke number is the smell #26 exists to make visible.

| tier                     | keyed by           | for                                                                                                                    |
| ------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `public-unauthenticated` | IP                 | anything reachable without a session                                                                                   |
| `authenticated-read`     | actor              | ordinary reads                                                                                                         |
| `authenticated-write`    | actor              | ordinary writes                                                                                                        |
| `metered`                | actor              | **anything that spends money or a provider quota** — payments, refunds, SMS, push, translation, assist actions, export |
| `webhook`                | source / signature | signed machine callbacks                                                                                               |

Refine it if the inventory shows a real sixth case. Do not refine it because a single endpoint would
like its own number.

**`metered` is the one that matters most.** The owner's metered-provider policy deliberately has no
hard spend ceiling — an explicit call, with the risk stated. A policy without a ceiling depends
entirely on the metered surface being both limited and visible. An unlimited metered call is a bug,
not a finding.

## Owner decisions you do not need to ask about

- **#560's supervisory capability is not held by any role by default.** "See what another operator
  did" is granted deliberately, per instance. Seed it registered and unassigned.
- **#561 is time-boxed to one working session.** If it overruns, land the decision you have with the
  open questions named. A spike that quietly ships code is not a spike.

## Things that will bite

- **#551, the scope-suffix bug, is closed.** Confirm that on `main` before you rely on a scoped grant
  for #560; if what you find contradicts it, fix it first and say so in the MR rather than working
  around it.
- **Nine models have no `id`** — their primary key is natural (a currency's ISO code, a setting's
  key, a country's code). They declare a `tiebreaker`. An id-set filter that assumes `id` answers 500
  on every one of them. The meta-test beside the contract checks columns against the schema; make it
  cover the new dimensions too. And per the shared contract: do not hand-write that list of nine.
- **The filter narrows; it never widens.** Prove it by constructing a caller who would otherwise see
  nothing and showing the filter cannot give them a row. Empty, never a 403 — a 403 confirms the row
  exists, which is the oracle both #558 and #560 must not become.
- **#26's report is only half done when it lists the gaps.** Every endpoint the pass finds
  unprotected is either fixed in this milestone or gets its own issue with a stated risk. A finding
  with no disposition is not a finding.
- You will probably add **no new endpoints at all**. If that holds, your bundle block goes entirely
  into `SKIPPED_BY_BLOCK_ALLOCATION` and you say so.

## Start

`/do-milestone M49` — breakdown first, into `docs/milestones/M49-list-contract-completeness.md`,
task ids `T49.n`. Present the breakdown and wait for approval before writing feature code.
