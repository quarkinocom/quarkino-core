# T30.155 — Saved export column sets: a private record that confers nothing

Closes #779.

Five CRUD routes over a preset an operator saves for one exporter. The scenario class has two halves
that fail in opposite directions: ordinary private ownership, where the answer to somebody else's id
must be indistinguishable from an id that never existed; and the one the feature exists for, which is
that a preset is a shorthand and never a permission.

## What was already there

`test/integration/export-presets.test.ts` is 695 lines and covers all thirteen acceptance criteria,
driving the real routes over HTTP. The load-bearing case — citing a preset that names a person's
column, as an operator without the capability, and asserting the refusal is **identical** to the one
naming that column by hand produces — is there, written as a comparison between two responses.

**None of that is repeated here.** Two tests of one rule disagree the day the rule changes, and the
one that lives beside the citation path is the one that should win. The scenario documents credit it
criterion by criterion.

What was missing was B-AC2: no file under `test/endpoint/`, and no scenario document. The five
endpoints had never been worked as a class matrix, which is where the gaps turned out to be.

## What the class matrix found

The integration file is organised by acceptance criterion, so it asserts the rules and not the
surface. Reading the five routes class by class produced fifteen scenarios it does not carry, and
three of them are the kind that only a matrix finds.

- **A customer session was never asserted.** The integration file checks a guest gets 401 on every
  route. A signed-in customer — authenticated, and not an administrator — is a different answer
  (403) on a different code path, and it is now asserted on all five.
- **Two name checks answer 400 and are not the same check.** `minLength: 1` on the schema is
  satisfied by a single space; the service trims and refuses separately. A test that sent only `""`
  exercises the schema and reports the service's check as covered. The scenario sends whitespace and
  asserts nothing was stored under an empty name. Removing the service's trim reddens it alone.
- **The response must not name the owner, and the guard is a PAIR.** `ExportPresetRow` carries
  `ownerId` — the repository selects it because the service needs it — and `renderPreset` does not
  emit it. Measured: making the renderer emit it reddens nothing, because
  `additionalProperties: false` on the response schema strips it; both together redden the scenario
  alone.

That last one is the **second** surface in this lane with that shape — the export status read in
T30.110 is the other — and it is worth stating as a general rule now rather than as a coincidence
twice: a single-layer sabotage coming back green does not mean the test is blind. It can mean the
other layer is holding, and a test that watches the wire is watching the right place.

## The three ownership comparisons watch three different guards

The obvious reading is "three routes, one owner check, three tests of the same thing". It is wrong,
and the sabotage log is how that was established rather than assumed.

Dropping `ownerId` from `findPresetForOwner`'s `where` reddens the **read** comparison and nothing
else. `PATCH` still answers 404, because `updatePresetForOwner` reports zero rows changed and the
service turns that into the same not-found; `DELETE` never touches that function at all. So each of
the three comparisons is the only witness for its own guard, and collapsing them into one would leave
two guards unwatched.

## Why the comparisons are comparisons

Two responses that happen to agree today are not the same as two that must agree. A later change
adding a reason to one of them — "that preset is not yours", which reads like helpfulness — turns a
private record into a way to probe for ids, and a test asserting `404` twice would not notice. Every
ownership scenario here, and the exporter-visibility one, asserts the two bodies are equal.

## The finding

### 🔴 #997 — a message key thrown from nowhere, kept alive by two comments that are both wrong

`transfer.saved_view_not_yours` is thrown from nowhere. Its only two occurrences in `src/` outside the
catalogues are doc comments.

`filters.ts:47` says it is kept because "the message is still the right one for the `SavedView`
MUTATION path, which does answer 403 to a non-owner (`saved-view.service.ts:requireOwnedView`)".
`requireOwnedView` throws `admin.saved_view_not_found` and `admin.only_the_owner_may_modify_a`. It
has never thrown this key.

`presets.ts:36-40` warns that presets answer 404 where `SavedView` answers 403, says "the two should
agree and one of them is wrong", and states it was "filed rather than quietly harmonised". The
disagreement no longer exists — `filters.ts` moved the citation path to 404 for exactly the reason
the comment asks for — and no issue was ever filed. A reader of `presets.ts` today is told there is
an open inconsistency between two refusals, and there is not.

Nothing could notice. `test/unit/message-catalog.test.ts` asserts en⇄fa parity and the placeholder
dialect; neither can see a key nothing reaches. A crude scan puts the order of magnitude at 73 keys
with no literal occurrence in `src/` and no dynamically-built prefix — that number is not the claim,
because some may be reached by a constant the scan cannot follow. The claim is that nothing measures
it, so the true figure is unknown to the project.

Not repaired here: `src/i18n/messages/*` and `test/unit/*` are outside a QA worktree's lane. The
issue proposes the liveness check beside the parity one, with a declared dynamic-prefix allowlist —
the allowlist being the interesting half, since `authz.action.*` and its siblings are built from a
template and must stay.

## Sabotage log

Every 🔴 scenario was proved able to fail. Each row is a full run of the file, and each was restored
with `git checkout -- <path>`.

| Sabotage                                                  | Reddened                                |
| --------------------------------------------------------- | --------------------------------------- |
| The preset read stops being keyed by owner                | the READ comparison, alone              |
| `renderPreset` emits `ownerId`                            | nothing (the response schema strips it) |
| `exportPresetSchema` admits `ownerId`                     | nothing (the renderer produces none)    |
| Both together                                             | the owner-leak scenario, alone          |
| An exporter the operator may not run gets its own refusal | both exporter-visibility comparisons    |
| A blank name is stored rather than refused                | the whitespace-name scenario, alone     |
| The unique-index violation stops becoming a 409           | both conflict scenarios                 |
| Deleting a preset that is not there answers 204           | the delete scenarios, both of them      |
| An unknown column is refused without being named          | both column-validation scenarios        |

## Acceptance criteria

The bundle's own thirteen are proved on the citation path, which is where they can fail, and the
scenario documents point at the named test for each. Restating them under `test/endpoint/` would have
produced a second implementation of each rule.

| AC                                                                                   | Where                                                                                                                                      |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 — a cited preset is refused exactly as a hand-typed column is                      | `test/integration/export-presets.test.ts` — as a comparison between two responses                                                          |
| 2 — a holder citing it still needs a reason                                          | same file                                                                                                                                  |
| 3 — somebody else's preset is 404 on read, edit, delete and citation                 | `export-presets.test.ts` here for the three CRUD routes, each against an id that never existed; the citation half in the integration suite |
| 4 — a stale column is refused at citation, naming it                                 | integration suite                                                                                                                          |
| 5 — `presetId` and `columns` together are refused                                    | integration suite                                                                                                                          |
| 6 — a preset from another exporter is refused, naming it                             | integration suite                                                                                                                          |
| 7 — the file carries the exporter's column order                                     | integration suite                                                                                                                          |
| 8 — the job holds the resolved list, never the preset id                             | integration suite, by deleting the preset and re-reading the job                                                                           |
| 9 — an empty column list is refused at creation                                      | `export-presets.test.ts` here                                                                                                              |
| 10 — the name is unique per owner and exporter                                       | `export-presets.test.ts` here, all three sides of the key                                                                                  |
| 11 — an exporter the operator may not run is the same 404 as one that does not exist | `export-presets.test.ts` here, compared byte for byte, on both the list and the create                                                     |
| 12 — the preset is the operator's own personal data                                  | integration suite, in the export bundle and on account deletion                                                                            |
| 13 — a guest is 401 on all five; nothing is metered                                  | `export-presets.test.ts` here, plus the customer-session 403 the criterion does not ask for                                                |

## Files

- `test/endpoint/admin/export-presets.test.ts` — new, 33 tests
- `docs/endpoints/scenarios/admin-export-presets/` — five scenario documents, 29 scenarios

Nothing under `src/` changed.

## The fast check

```
npm run typecheck                          4 tsconfigs, exit 0
npx vitest run test/endpoint/admin         102 files · 2582 passed | 103 skipped (2685)
npx vitest run test/endpoint/_meta/         21 files · 146 passed (146)
```

`perf: pending` on four; `notBenchable` on the delete, because deleting is not idempotent and after
the first request every other one measures the 404. The gate and the benchmarks belong to the
coordinator.
