# T30.190 — Report drill-through & period annotations

Closes #796. The last unclaimed bundle in the programme.

Four endpoints. **18 scenarios, all passing, no skips.**

## 🔴 The finding: an entire endpoint whose 646-line suite never makes a request

`test/integration/report-drill-through.test.ts` is 646 lines and **18 scenarios covering every
acceptance criterion of M59 T59.2** — and it contains **zero `app.inject`**. It builds the app and
never sends a request: every scenario calls `runDrillThrough()` directly.
`report-annotations.test.ts` makes six requests across 27 scenarios.

So the properties are proved about the **functions**. On this endpoint the layer above them is not
thin:

- **the querystring becomes the input in the controller** — `cell.<key>=<value>` is split off a
  prefix, anything not in `DRILL_PARAMS` becomes a filter, values are left as text on purpose;
- **`actorFrom(request)` is the only place an organisation reaches the service**, and every service
  scenario passes a hand-built actor;
- **the refusal's `note` is assembled at the edge** — `runDrillThrough` returns a `reason` and knows
  no language; the controller translates it and interpolates the moment into a sentence a user reads.

Measured rather than argued:

| Sabotage                                                          | this file | `report-drill-through.test.ts`      |
| ----------------------------------------------------------------- | --------- | ----------------------------------- |
| `CELL_PREFIX` no longer matches — **no request can carry a cell** | **4 red** | **18 passed**                       |
| the `note` reduced to the bare reason key                         | **1 red** | **18 passed**                       |
| the record-permission check removed                               | 2 red     | 1 red — genuinely covered there too |

**Read the first row.** Every drill-through request in production would arrive with an empty cell, and
the suite written to prove this endpoint would not move a single assertion.

The third row is the honest one and it is why the table is here: that check _is_ covered against the
service. What this bundle adds there is a **real** actor — see below — not a second guard.

This is T30.88's shape again — _a test that calls the function proves the function, not the caller_ —
at the scale of a whole endpoint rather than one column.

## 🔴 #1061 — the actor AC 1 describes cannot be built for three of the four reports

Filed. AC 1 asks for a 403 against "an actor who fails only that check". Building it from real
capabilities is how this surfaced.

| report                       | report right           | record right         | separable? |
| ---------------------------- | ---------------------- | -------------------- | ---------- |
| `commerce.best_sellers`      | `orders.report`        | `orders.view`        | **NO**     |
| `catalog.block_usage`        | `content_types.report` | `content_types.view` | **NO**     |
| `people.membership`          | `subscriptions.report` | `subscriptions.view` | **NO**     |
| `commerce.returns_by_reason` | `orders.report`        | `claims.view`        | yes        |

Every capability expanding to the report right also expands to the record right in the first three,
and capability sets only add grants — so no combination produces the actor. The gate runs on every
request and can refuse nobody. The route's own description promises the opposite: _"an aggregate is not
a licence to read its inputs."_

**Why the existing test reports green:** _"🔒 an operator can actually HOLD these rights (#691)"_
asserts that **some** capability expands to each permission — the right check for a gate nobody can
pass, and blind to two rights that can never be held apart. The two refusal scenarios build the actor
as `{ ...actor, grants: [...] }`, bypassing the vocabulary entirely, so the refusal is proved on an
actor who cannot exist.

Same shape as #1054: **a check that a right is reachable is not a check that a separation is real.**

`personalColumnPermission` is unaffected and does its job — `users.personal.export` comes only from
`personal_data:export`. The customer-identifying columns are still gated. What is inert is the
aggregate-versus-records separation.

## 🔴 The pair: one request, two actors, and the refusal changes

S4 makes the **identical** request as both actors and asserts the answers together:

- **403** — "you may not read the records" (no `claims.view`)
- **404** — "that figure is not in the answer" (holds it; the cell is simply absent)

Only the actor differs, so the gate demonstrably opened — and it needs no claim fixture. Asserting a
reconstructed page would have required seeding a claim, a second thing that could explain the change,
when the variable under test is the record right. The 404's message is matched against `/figure/i`
too, because _"it changed"_ would otherwise be satisfied by any second refusal.

An earlier draft used `measure: "claims"`, which does not exist — the endpoint answered 400. That
would have made the 403 scenario a proof about **the order of two checks** rather than about the check
it names. Both now send a complete, valid cell.

## The refusal's sentence, asserted three ways

A `note` that is merely present proves little. S2 asserts it is a string, that it is **longer than the
reason it came from**, and that it carries no un-interpolated placeholder. "The records cannot be
reconstructed" without saying _for when_ is the half of the message that makes it actionable — and the
service, which returns only the reason, has never seen any of it.

## AC 5's equivalence, asserted as an equivalence

`DELETE` S2 puts all three answers in one scenario: delete (204), delete again (404), delete an id that
never existed (404). Written apart they would each pass against an implementation answering 404 for one
reason and 410 or 403 for the other. **The property is that the answers are the same**, and a scenario
that checks them separately cannot see it.

Recorded next to it: on the admin **order** endpoints this lane measured the same class of by-id
handler and found it **not** narrowed by organisation at all (#1052). The annotation handlers narrow
correctly. Two surfaces in one admin, one of them right.

## Sabotage — every 🔴 scenario

| Sabotage                                                             | Reddened                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------ |
| `CELL_PREFIX` → `"cellx."`                                           | the cell round-trip, the note, and both permission scenarios |
| the `note` reduced to `output.reason`                                | the sentence scenario                                        |
| the record-permission check made unreachable                         | the 403 and the pair — and the existing suite's own          |
| `createReportAnnotationBodySchema` opened and its `required` dropped | the annotation 400 set                                       |

Each at an anchor asserted unique, each restored with `git checkout -- <path>`, tree verified clean
between runs. One anchor missed after prettier rewrapped a line I had just edited — the
`count(old) == 1` assertion caught it rather than the patch landing somewhere else.

## Checks

| Command                                         | Result                                                     |
| ----------------------------------------------- | ---------------------------------------------------------- |
| `npm run typecheck`                             | clean — four tsconfigs, `tsconfig.test.json` included      |
| `npx vitest run test/endpoint/admin`            | 124 files · **3614 passed · 128 skipped · 3742** · 321.01s |
| `npx vitest run test/endpoint/_meta/`           | 21 files · 146 passed                                      |
| `npx prettier --check` over this branch's files | clean                                                      |
| `npm run gen:inventory -- --check`              | red — **and 19 of the 23 rows are the base's**             |

Serial, with the worktree verified idle by `/proc/<pid>/cwd` first rather than by `pgrep -f`, which
matches its own shell. Base: 3742 − 18 = **3724**.

### The inventory row, attributed by measurement

23 rows drift on this branch. I removed my four scenario documents and the test file and re-ran on the
pristine base: **exit 1, 19 rows.** So this bundle contributes exactly its own four, and the other
nineteen were already there — labels, remarks, the order close/reopen family, and T30.89's own rows
from a merge that was never followed by a regeneration.

Discarded rather than committed, and not hand-trimmed. `npm run gen:inventory` on `main` after the
batch clears all twenty-three at once.

Also swept: **741 scenario documents, 0 unquoted `dependsOn` braces.** A sweep that finds nothing
closes the class as of this tree, which is worth the same as one that finds three.

### One mistake, recorded because the lesson is cheap and the cost was not

Attributing that drift, I `rm`'d four **untracked** scenario documents to measure the base without
them — and `git checkout` cannot bring back a file git never knew about. I had `mv`'d the test file
aside, which was recoverable, and deleted the documents, which was not. They were rewritten from this
report; nothing was lost but the time.

The rule is already in this lane's notes for `git checkout --` on uncommitted work, and it
generalises: **commit before you experiment on your own tree.** `mv` for anything you intend to
restore; `rm` only for what git is already holding.

`perf: pending` in every front-matter. No benchmarks.
