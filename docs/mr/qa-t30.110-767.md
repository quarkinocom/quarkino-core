# T30.110 — The export engine: what may be taken, and by whom

Closes #767.

Seven endpoints, eighteen acceptance criteria. The scenario class is DISCLOSURE — an export is the
largest thing this system can hand out in one action — and every interesting failure here is silent:
a file with more rows than the requester could have listed, a file with fewer columns than they asked
for, and a link that works for the wrong person.

## What was already there, and what this adds

Six of the seven endpoints were already reached by a test under `test/endpoint/`, and the engine's
own behaviour is covered end to end by `test/integration/export-engine.test.ts`. The gap was not
coverage in general; it was three specific things.

- **`test/endpoint/admin/exports.test.ts` named no endpoint.** Its describes were titled by status
  class, so `conventions.test.ts` read no endpoints out of it and the inventory called the file
  untested. The per-endpoint describes added here fix that for this file (the wider sweep is #944).
- **The row count was uncovered end to end.** The engine suite registers its own exporter against the
  live registry, which is the right way to test the runner — but its source is a synthetic in-memory
  array whose `page()` ignores the resolved predicate. Its row count is the same under every scope
  there is, so it cannot witness the narrowing no matter what it asserts.
- **Three claims were made in comments and titles rather than in assertions.** "Downloads nothing"
  on a test that attempts no download; "nothing was refused" beside an assertion about a boolean;
  `tokenHash !== token` standing in for "stored hashed".

## The findings

### 🔴 #989 — every scope suffix in the authorisation model is unreachable

`:own`, `:all` and `:all_orgs` are resolved by the read paths and cannot be held by anybody.
`expandAlias` emits bare `resource.action` strings, `role_capabilities` stores a capability rather
than a permission, and `permissionsForCapabilities` is the only producer of `actor.grants` on the
request path. So every caller who arrives over HTTP holds `all` / `own_org`, for every permission,
always.

Two test comments already record this, both saying it holds "until T33.2c". **T33.2c is #136 and it
is closed**, so the note now points at finished work and reads as a limitation that was lifted.

There is no leak today — the unreachable readings are all the wider ones, so the effective behaviour
is the narrow one. The risk runs the other way: a change that makes suffixes grantable turns on
twenty-odd untested widenings at once, and `gate.ts` alone has two branches (`:own` refused on an
exporter with no owner column, `:all_orgs` widening to the instance) that no request can reach.

It is also why two of this bundle's own criteria have no witness on the wire: AC2's `users.list:own`
operator cannot be created, and AC1's record-level half has no vehicle — exactly one exporter in the
system declares an owner column. Both are asserted where they can be, at the predicate, in
`src/services/export/gate.test.ts`, and the structural fact is now asserted directly so that the day
it stops being true the test says so.

### 🔴 #990 — the job list's organisation reach is keyed to `users.list`

`export.controller.ts:144` resolves `orgScopeFor(actor.grants, "users.list")` for the generic export
job list. The quota read in the same file resolves `"supervision.list"`, which is the right shape.

Harmless today for two reasons, and both are accidents of other code: `requestedById` is applied
unconditionally in the repository, and no suffix is grantable (#989). Either accident going away
makes the line load-bearing while keyed to a resource unrelated to what it lists. Recorded
as-behaves with the issue linked rather than repaired here — it is shared authorisation logic, and
the replacement permission is an owner call.

### A guard that is a PAIR, and a single-layer sabotage that proves nothing

The status read must not carry the collection credential — it is polled every second by an open
panel, so whatever it carries it hands to whoever can read the status. Measured over the whole file:

| Sabotage                                               | Reddens                  |
| ------------------------------------------------------ | ------------------------ |
| `toJobDto` returns `tokenHash` and `objectKey`         | nothing                  |
| `transferJobSchema` admits `tokenHash` and `objectKey` | nothing                  |
| both together                                          | the leak scenario, alone |

The mapper's comment says the row is "deliberately NOT" returned and a reviewer reads that as the
control. It is the statement of intent; the enforcement is `additionalProperties: false` on the
response schema. Neither alone is the guard. A refactor removing either sees no test fail, and the
second removal is the one that leaks.

Worth writing down because the usual reading of a green sabotage — "the test is blind" — is wrong
here. The test watches the wire, which is the right place; a single-layer sabotage simply cannot
reach it.

### A leak assertion whose pass depended on the vocabulary of the data

The catalogue must not carry a column's `source`, which names the model and column it is read from.
Written as a substring search for `source` over the serialised body, it failed immediately — on
`consentSource`, a column legitimately called that. A substring leak assertion passes today and
starts failing on an unrelated rename, which is the wrong way round. It is now asserted over each
column object's key set.

## The scenarios that carry their own control

Two assertions here are satisfied by a broken implementation unless a second run pins them:

- **The row count.** "Three rows" is satisfied by an exporter that always returns three. So the same
  operator runs the same export again with the other organisation's rows moved into reach, and the
  count follows to five. One run proves a number; two prove the number came from the scope.
- **The download binding.** "403 for another operator" is satisfied by a link that works for nobody.
  So the same link is asserted 200 for its requester in the same test.

And one that is a fact about the data rather than a branch: a cancelled export holds no collection
credential, because `tokenHash`, `objectKey` and `expiresAt` are written in the same update that sets
`READY`. There is nothing to present, so presenting anything is byte-identical to presenting a token
that never existed — which is exactly what AC8 asks for, obtained for free.

## Sabotage log

Every 🔴 scenario was proved able to fail. Each row is a full run of the file, not a `-t` filtered
one, and each was restored with `git checkout -- <path>`.

| Sabotage                                                                   | Reddened                                           |
| -------------------------------------------------------------------------- | -------------------------------------------------- |
| The personal column is silently dropped instead of refused                 | the explicit-request scenario, alone               |
| The default set stops filtering the personal columns                       | the default-set scenario, alone                    |
| The organisation predicate is dropped from the export scope                | the row-count scenario, alone                      |
| A capability starts expanding to an `:all_orgs` grant                      | the suffix scenario **and** the row count          |
| The job mapper returns the credential                                      | nothing (the response schema strips it)            |
| The response schema admits the credential                                  | nothing (the mapper does not produce it)           |
| Both together                                                              | the status-leak scenario, alone                    |
| The token is stored reversibly, on both sides, so the download still works | the SHA-256 scenario, alone                        |
| The download stops checking `requestedById`                                | the binding scenario **and** the byte-identity one |
| A token that never was gets its own message key                            | the byte-identity scenario, alone                  |
| The collection credential is issued at QUEUED                              | the cancel scenario, alone                         |
| The completion audit keeps a sample row                                    | the audit scenario, alone                          |
| The quota figure becomes the largest export rather than the sum            | the cumulative scenario, alone                     |
| The quota window stops filtering on READY                                  | the READY-only scenario, alone                     |
| The quota window resets with the calendar month                            | the rolling-window scenario, alone                 |
| A hard ceiling refuses the export past the threshold                       | the soft-ceiling scenario, alone                   |

The `:all_orgs` row is informative rather than noise: granting the suffix on list permissions widens
the export's reach to every organisation, so the row-count scenario reddens too. The two assertions
agree about what the organisation narrowing does.

## Acceptance criteria

| AC                                                  | Where                                                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1 — rows by count, organisation scope               | `exports.test.ts` — the row-count scenario with its control                                                                     |
| 1 — record-level scope                              | No vehicle: exactly one exporter declares an owner column and `:own` is not grantable (#989). Predicate-level in `gate.test.ts` |
| 2 — scope from the LIST permission                  | No witness on the wire (#989); asserted at the predicate in `gate.test.ts`, and the structural fact asserted directly here      |
| 3 — a personal column refused, never dropped        | `exports.test.ts`, with the absence of the job row                                                                              |
| 4 — the default is not a request for them           | `exports.test.ts`, both halves, plus the consequence for a holder                                                               |
| 5 — reason required, and refused where not required | `exports.test.ts`, persisted trimmed                                                                                            |
| 6 — the link is bound to the requester              | `exports.test.ts`, with the premise asserted                                                                                    |
| 7 — the token stored hashed                         | `exports.test.ts` — the column is the SHA-256 of that token                                                                     |
| 8 — expired says expired, the rest are identical    | `exports.test.ts`, compared byte for byte                                                                                       |
| 9 — a failed or cancelled export leaves nothing     | `exports.test.ts` — no token, no object, nothing in storage                                                                     |
| 10 — cancel is idempotent                           | `exports.test.ts` (pre-existing, kept)                                                                                          |
| 11 — progress bounded in frequency                  | `test/integration/export-engine.test.ts`, by counting writes; the endpoint asserts the bound is exposed                         |
| 12 — audit carries counts, not values               | `exports.test.ts`, against a recognisably unique value                                                                          |
| 13 — the quota read and the supervision gate        | `export-quota.test.ts` (pre-existing)                                                                                           |
| 14 — cumulative across the period                   | `export-quota.test.ts`, ten of 1,100 against one of 900                                                                         |
| 15 — READY jobs only                                | `export-quota.test.ts`, against CANCELLED, FAILED, QUEUED and RUNNING                                                           |
| 16 — a rolling window, at the boundary              | `export-quota.test.ts`, 29 days in and 31 days out                                                                              |
| 17 — crossing the threshold refuses nothing         | `export-quota.test.ts` — a real export from over the line, collected                                                            |
| 18 — organisation reach under the supervision gate  | `export-quota.test.ts` (pre-existing)                                                                                           |

## Files

- `test/endpoint/admin/exports.test.ts` — 20 tests added, 47 in the file
- `test/endpoint/admin/export-quota.test.ts` — 4 tests added, 15 in the file
- `docs/endpoints/scenarios/admin-exports/` — seven scenario documents, 57 scenarios

Nothing under `src/` changed.

## The fast check

```
npm run typecheck                          4 tsconfigs, exit 0
npx vitest run test/endpoint/admin         90 files · 2073 passed | 82 skipped (2155)
npx vitest run test/endpoint/_meta/        21 files · 146 passed (146)
```

`perf: pending` on all seven, except the download route which is `notBenchable` — each request
consumes a single-use fixture, so a load test would measure the fixture builder. The gate and the
benchmarks belong to the coordinator.
