# Programme — endpoint QA, then the admin panel

**Status:** ✅ **Approved by the owner, 2026-09-09.** This is the ordering decision for everything
after M67. It is not a breakdown — M30's own document is that, and it is 7,014 lines. This records
**what order the work happens in, and why**, because that was the part nobody had written down.

---

## What was found before the roadmap was written

Three findings from the survey that preceded this, each verified rather than assumed. They are the
reason the order below is what it is.

### 1. M30's Phase 0 is finished, and its contracts already say what we were about to re-invent

T30.1–T30.7 are closed: the parallel harness, the conformance sweep, the derived inventory and
dependency graph, the model factories, the perf harness, the QA kit, and the bundle map. What
remains is **90 bundle issues** — 6 in Phase 1 (46 public endpoints), 15 in Phase 2 (101 user
endpoints), ~69 in Phase 3 (601 admin endpoints) — plus two epics and one autocannon pass.

The scenario contract (13 mandatory classes, floor of 5, typical 8–12) already contains the two
rules the owner asked for in his own words: **a 2xx is not proof** (`round-trip` is mandatory and
mechanically enforced) and **a test may not be made green by changing product behaviour**. The
parallel execution policy already exists too, with lane ownership, per-worktree databases and Redis
indexes, derived artefacts the main session alone regenerates, and push-don't-merge. Its lane count
is **measured, not guessed**: 3 worktrees editing, 2 full suites at once.

### 2. 🔴 The inventory domain was built without an admin API

748 endpoints. Zero exact duplicates, zero trailing-slash twins. Of 746 service modules, 679 are
reachable from a route; nearly all of the other 67 are sweeps, workers and provider plugins that
correctly have none.

**Inventory is the exception.** Eight modules are unreachable from any route, and they are not
sweeps — they are the day-to-day operations of a warehouse:

| module                                                        | what it does                            |
| ------------------------------------------------------------- | --------------------------------------- |
| `items.ts`                                                    | receive, move and hold a physical piece |
| `stocktake.service.ts`                                        | the whole of M67 T67.4                  |
| `reconcile.ts`                                                | does the figure agree with the ledger?  |
| `units.ts` · `unit-price.ts` · `options.ts` · `composites.ts` | units, unit price, options, sets        |

The admin surface for all of it is six endpoints, four of which are the reason vocabulary. **There is
no way to put stock into the system through the API.** M38 built the ledger and M67 built costing,
stocktake and warranty; neither shipped an operator surface, because neither breakdown had an
acceptance criterion asking for one.

This is why step 2 below exists, and why step 1 exists at all: the gap was invisible until somebody
asked which services no route can reach.

**The naive CRUD scan was mostly wrong, and that is worth recording.** It flagged 48 resources as
having incomplete CRUD. Checked one by one, almost all were deliberate: `ip-blocks` has
`POST /{id}/lift` rather than DELETE so the audit record survives; wallets have `/adjust` and
`/status` because a money ledger is never deleted; tax classes, rates and zones have `isActive` **and
effective dating**, so a rate that priced last year's order is deactivated, never removed. A shape
that looks like a gap in a table is not one.

### 3. Multilingual is already built, and further along than the Quark original

en/fa catalogues of 61 files each with key-parity asserted in the gate; `accept-language`,
`request-locale`, `error-catalog`, `message-catalog`, `merge-catalog`, `interpolate` and a **pseudo
locale** for finding untranslated strings; `translationGroupId` on ten models; per-locale
translations for divisions, spec forms and taxonomies; and a full translation workbench — coverage,
glossary with import, translation memory with a savings figure, bulk machine translation with an
estimate, and an approve/reject review queue.

What is left for "clean multilingual" is **panel-side**, not backend.

---

## The three corrections this roadmap makes to the original plan

**1 — The panel does not wait for all 748 endpoints.** Phase 3 alone is 601 admin endpoints across
~69 bundles. Three parallel lanes still put that in months, and a panel that waits has nothing to
show for any of them. The panel starts after Phases 1–2 and a **prioritised slice** of Phase 3.

**2 — Three optimise-and-remeasure cycles for every endpoint is waste.** Most of the 748 are a single
SELECT and are already inside their target. Measure everything; optimise only what misses. A cycle
spent proving a 4 ms endpoint is fast is a cycle not spent on the one at 400 ms.

**3 — Admin endpoints are prioritised by the panel's screens, not alphabetically.** This was the
owner's own point and it is the load-bearing one: until the screens are known, "which 601 endpoints
first" has no answer.

---

## Performance targets — per tier (owner's decision, 2026-09-09)

Already implemented in `scripts/perf/budget.ts`; recorded here because the decision was made again
in ignorance of it, which means it was not written where anybody looks.

| tier | what                    | good (p95) | great (p95) |
| ---: | ----------------------- | ---------: | ----------: |
|    0 | infrastructure          |      30 ms |       15 ms |
|    1 | public storefront reads |      50 ms |       30 ms |
|    2 | authenticated account   |      80 ms |       40 ms |
|    3 | machine / webhooks      |     100 ms |       50 ms |
|    4 | back-office             |     100 ms |       50 ms |

`classify()` returns `pass` at or under **good**, `warn` up to 1.5×, `fail` beyond. A global 100 ms
applies to any tier not listed. This supersedes "under 100 ms is good" as a single number: a
`GET /health` at 90 ms is a failure, and a year-wide aggregate report at 90 ms is a success.

---

## The order

|    step | what                                                                                                                           | why it is here and not later                                                                                                                                                                                   |
| ------: | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|   **0** | **Calibrate on T30.8** — the smallest bundle, 8 infrastructure endpoints, taken all the way through scenarios, tests and bench | The owner asked for a trial run before parallelising. If the scenario contract survives contact with a real bundle, every later bundle is a repeat; if it does not, we learn it on 8 endpoints rather than 748 |
| **0.5** | **Skills** — `endpoint-qa`, `scenario-authoring`, `perf-tuning` in this repo                                                   | So parallel lanes produce the same shape of work without the main session reviewing style                                                                                                                      |
|   **1** | **The screen manifest + gap audit** — every panel screen mapped to the endpoints it calls, derived rather than written         | The only honest way to prioritise 601 admin endpoints. Its by-product is the list of features with no endpoint — inventory was the first, found this way                                                       |
|   **2** | **Close the inventory gap** — a small milestone giving items, stocktake and costing an operator surface                        | Without it the panel cannot have a warehouse screen at all                                                                                                                                                     |
|   **3** | **M30 Phases 1–2** — 21 bundles, 147 endpoints, 3 parallel lanes                                                               | Infrastructure, and the panel depends on sign-in, profile and cart                                                                                                                                             |
|   **4** | **The panel starts**, in parallel with Phase 3                                                                                 | Phase 3 arrives slice by slice; each finished slice unblocks its screens                                                                                                                                       |
|   **5** | **M30 Phase 3**, in screen-manifest order                                                                                      | Not alphabetical                                                                                                                                                                                               |
|   **6** | **The performance pass** — serial, main session only                                                                           | Five concurrent benches measure each other rather than the endpoints (M30 § parallel execution policy, rule 7)                                                                                                 |

---

## Additions to the plan, beyond ordering

- **A typed client generated from `openapi.json`.** The spec is already generated and `spec:diff`
  already catches breaking changes to it. If the panel consumes a generated client, a breaking change
  breaks the panel **at compile time in CI**, not at runtime in front of an operator.
- **The onboarding tour needs a backend.** A floating first-visit hint per screen has to know whether
  this admin has seen it. There is no per-admin tour-progress resource today.
- ~~**White-label needs a branding settings group.**~~ **Wrong when written, corrected 2026-09-09
  while reading `config.service.ts` for T30.8.** The `branding` group already exists and is seeded —
  `site_title`, `logo`, `favicon`, `primary_color`, `secondary_color`, `font_family`,
  `default_locale`, `text_direction` — and `GET /config/` already returns all of it as
  `branding`, with logo and favicon resolved to `/media` URLs. The panel can theme itself from the
  backend today. What is genuinely missing is only a **panel-specific** theme if the panel is to look
  different from the storefront; that is a decision, not a gap.
- **A non-trivial minority of admin endpoints still have no fine-grained `x-permission`**, only the
  coarse capability gate — 88 of 540 as this is written, but derive it rather than trusting the
  number: `awk -F'|' '$4 ~ /^ *\/admin/ {n++; if ($7 ~ /[a-z]/) p++} END {print n, p, n-p}'
docs/endpoints/INVENTORY.md`. For the panel that means a navigation tree that cannot be built exactly from what the operator
  may do — and M67 showed what a mis-wired permission costs: the margin report answered 403 to
  everybody, super-admin included.
- **Scenario documents as product documentation.** Each one states what an endpoint does and what it
  refuses. Wired into the MCP server, the panel session can ask what an endpoint actually does before
  implementing a screen against it, instead of inferring from a schema.
- **Bench figures as a ratchet.** A pinned p95 per endpoint makes a performance regression fail like a
  broken test, rather than being noticed a quarter later.

## 🔴 Found after approval (2026-09-09): every bundle issue's "Current state" is wrong

Step 1 of the order below is the screen manifest and gap audit. Half of it — _which endpoints are
already exercised_ — turned out to be answerable today, and the answer changes how the remaining
bundles should be worked.

**The measurement — corrected, and the first one was wrong.** The first pass matched only literals
written as `url:` or `.inject(…)`, and reported 99 endpoints as untouched. It had missed every test
that passes its path through a helper — `read(admin.cookie, "/admin/history/…")` — which is most of
the admin suite. A second draft over-corrected by treating an interpolated segment as a wildcard,
and reported `GET /me/inbox` as covered by an admin divisions test. **Neither number should be
quoted.** The one below is derived by `scripts/endpoint-inventory/existing-work.ts`, which is
unit-tested, sabotage-verified and re-run by `npm run gen:bundles`:

|                                                                  | endpoints |
| ---------------------------------------------------------------- | --------- |
| already have a test under `test/endpoint/`                       | **180**   |
| exercised, but only from `test/integration/` or `test/contract/` | **326**   |
| reached by nothing                                               | **55**    |

That is the 561 endpoints the 82 open bundle issues claim. Over the whole surface — all 748, closed
bundles included — it is 244 / 425 / 79.

**Three bundles are genuinely empty**, and they are where a first-ever exercise is most likely to
find something: T30.43 delivery windows and slots (#612, 7 endpoints), T30.95 notification route
ordering (#655, 3) and T30.96 the in-app inbox and push devices (#656, 7).

**The defect.** All 82 open bundle issues carried the same generated sentence:

> Phase N · lane L · X endpoints, none of which has a scenario document or an endpoint test yet.

It came from one line — `scripts/endpoint-inventory/bundles.ts` — and it was **asserted where it
could have been derived**. The scenario-document half was true; the endpoint-test half was false for
180 endpoints and misleading for a further 326, and it appeared 124 times in
`M30-endpoint-qa-performance.md` as well.

This is the same shape T30.8 hit from the inside: #577's "Current state" claimed no coverage while
`auth-config`, `provinces-shape` and `health-ready` already had tests, and the bundle nearly wrote
duplicates.

**What it does not mean.** The work is not already done. Being reached by an integration test is not
the M30 standard: no scenario enumeration, no conformance floor, no bench row. What changes is the
**starting point** — most bundles begin by reading an existing test file, not by writing the first
one.

**Also corrected: 17 issues had a stale checklist.** Endpoints added to a bundle after the issues
were minted appeared in no issue at all — the "an endpoint cannot escape the QA programme" guarantee
holding in the generated document and failing at the issue layer.

**Fixed (2026-09-09).** `existing-work.ts` derives it, `bundles.ts` renders it, the milestone
document regenerates, and the 82 open issues were rewritten from it by script. `gen:bundles:check`
now fails when a test is added or moved, so the paragraph moves with the suite instead of ageing in
place — which is the actual repair. The shape is recorded in `lane-contract.md` as _a measurement
that counted its own instrument_, because the first working version did.

## 🔴 Found 2026-09-10: 35 bundles existed in the document with no issue at all

The paragraph above says the issue layer was repaired. It was repaired for the issues that existed.
**Thirty-five of the document's bundles had never been minted as issues** — every bundle from T30.110
upward, plus T30.78 — so 141 endpoints were in the plan, in the milestone document, and invisible to
the tracker. The guarantee this programme states, that an endpoint cannot escape the QA programme,
did not hold.

Fixed the same day by re-running `scripts/gitlab/create-issues.mjs --m M30`, which is the tool that
minted the other 96 and reads the same document, so the new issues are the same shape as the old.

**And a second defect it exposed.** That script matches an existing issue by **exact title**, so a
bundle renamed in the document after its issue was minted looks like a bundle with no issue. T30.78
was renamed from _The retention report_ to _The retention report and the purge dry-run_ when a second
endpoint joined it, and the run minted a duplicate (#766) beside the original (#647). Repaired by
keeping #647's number, giving it the current title and body, and closing #766 — but nothing would
have caught it except reading the output. The guard that would catch the next one is **#802**.

### The numbers, re-derived 2026-09-10

The figures earlier in this document were correct when written and are superseded here; they are left
in place rather than edited so the movement is visible.

|                         | 2026-09-09 | 2026-09-10 |
| ----------------------- | ---------- | ---------- |
| bundles in the document | 124        | **131**    |
| bundles with an issue   | 96         | **131**    |
| open bundle issues      | 82         | **120**    |
| closed                  | —          | **11**     |

Coverage over the whole surface, aggregated from the generated per-bundle sentences rather than
re-derived by hand:

|                                          | 2026-09-09 | 2026-09-10 |
| ---------------------------------------- | ---------- | ---------- |
| reached by a test under `test/endpoint/` | 244        | **262**    |
| reached only from elsewhere in the suite | 425        | **423**    |
| reached by nothing                       | 79         | **63**     |

The 131 bundles' checklists cover **748 distinct endpoints with no overlap and no gaps**, which is
the whole surface bar one: **`GET /`** is in the inventory and in no bundle. It is not a coverage
hole — it has a scenario document, a test and a 2 ms bench from T30.8 — it is a bookkeeping one.

## Open, and needed before step 4

**The admin panel repository.** The path given, the first client's admin repository,
does not exist on this machine. `~/Projects/panel` and `~/Projects/quarkinopanel` are both the older
Quark Vue panels. The correct path and GitLab project are still needed, and no skill can be written
for that repository until they are.
