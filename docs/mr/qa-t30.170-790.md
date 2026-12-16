# T30.170 — The first-run tour, and the progress that must survive re-authoring

Endpoint QA for the two routes of issue #790 — a tour whose steps are content, and whose real
contract is what happens to somebody's progress when an editor changes that content.

`docs/endpoints/scenarios/profile/{GET_me_onboarding,POST_me_onboarding_complete}.md` ·
`test/endpoint/account/me-onboarding.test.ts` — 23 scenarios, one skipped against a filed defect.

## The interesting failures are between two responses, not inside one

Most endpoints can be wrong in a single call. This one is mostly wrong **across time**: the tour is
edited after people have walked it. So most scenarios here are two-phase — read the tour, change the
content the way an editor would, read it again — and the assertion is about what moved and what did
not.

That shape is the whole reason the design records progress against the authored `step_key` rather
than an entry id, and the sabotage run proved it is load-bearing: **keying progress on the entry id
turns ten of the twenty-two scenarios red**, including every acceptance criterion about re-authoring.
A single-call test suite would have been green against exactly that mistake.

## 🔴 One defect filed: the tour is truncated at twenty steps

`listTourSpine` reads the steps with the shared entry lister and no page size, and `listEntries` ends
with `take: params.take ?? 20`. So a tour of more than twenty steps is silently cut short — and
invisibly, because `totalCount` counts only the steps that were shown, so the tour still reaches 100
percent. The steps past the cut are also **uncompletable**: `completeOnboardingStep` checks the same
truncated spine and answers 404 for a step the editor can see in the panel.

The response schema says the opposite in as many words — "not a paginated list contract,
deliberately… the bound is authorial" — so this is a stated decision quietly overridden one layer
down by a helper written for admin tables. Filed as [#916](../../../../issues/916), scenario written
and `skip`ped with the link.

It is latent: no instance has twenty steps today. It was found by asking what the endpoint does at
its own stated boundary rather than by anybody hitting it, and the failure mode when it arrives is
the bad kind — no error, and an editor who cannot see why the step they wrote does not appear.

## AC 2 — idempotence is that the clock does not move

`markStepComplete` is an upsert with `update: {}`, and the emptiness is the decision: "when did this
person first finish this step" is the fact worth keeping, and a timestamp that refreshes on every
re-post is a fact about the client's retry logic instead. The scenario captures the timestamp after
the first call and compares it after the second, in the response **and** in the row — asserting only
a 200 would pass against an unconditional update.

## AC 4 — the denominator shrinks with the numerator

A step naming a disabled feature is absent **and** excluded from `totalCount`, so the tour can still
reach completion. A tour stuck at four of five because the fifth step is about a feature this
instance does not have is a progress bar that never fills, which is worse than no progress bar. The
scenario completes the surviving step and asserts the tour reads one of one.

An unknown feature key counts as disabled, so a typo hides a step rather than pointing a new operator
at a surface that does not exist. Both halves are one scenario, because they are one rule.

## AC 6 and AC 1 look like they disagree, and the resolution is written down

AC 1 asks for an empty tour rather than an error "on both endpoints"; AC 6 asks for a 404 on an
unknown key. On an instance with no tour authored every key is unknown, so the write answers 404
while the read answers an empty 200. That is the right resolution — the empty-tour promise is about
the read, where there is something to return; on the write there is no step to name, and inventing a
200 would mean recording progress against a step that does not exist. It has its own scenario so the
next reader does not have to re-derive it.

The key is checked against the **spine**, not the filtered tour, and that difference has a scenario
too: a step whose feature was switched off between a client's read and its write is still a real
step, and refusing it would fail a client that is merely a moment behind.

## AC 7 — a fallback that says so

The list of steps and their order come from the default-locale rows; each step is then resolved into
the reader's locale one at a time, and reports the locale it was **actually served in**. Listing in
the reader's locale instead would make the tour _shorter_ in an under-translated language rather than
falling back, which is a silent hole in an onboarding rather than a visible gap — and sabotage 8
shows that mistake landing on the fallback scenario and on the translation-does-not-reset scenario at
once.

The scenario reads a mixed tour: one step translated, one not, requested in Persian. The step-level
`locale` and the envelope's echoed request locale are deliberately different things and both are
asserted.

## AC 5 — proved by absence, and by two actors

There is no path segment, query parameter or body field naming a user, so there is no ownership check
to forget. That is asserted twice over: the whole serialised body carries no user id, account address
or entry id; and two accounts complete different steps, after which each tour shows only its own and
the rows carry the right owners.

## Every 🔴 scenario was proved able to fail

Ten sabotages, each applied at an anchor asserted unique, each restored with
`git checkout -- <path>`, with the file count read beside the test count on every run.

| #   | What was broken                                     | What went red                                                                          |
| --- | --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1   | re-completing a step refreshes its timestamp        | `complete` S2 (AC2)                                                                    |
| 2   | progress is read without asking whose it is         | `read` S7 and `complete` S12 (AC5)                                                     |
| 3   | **progress is keyed on the entry id**               | ten scenarios, including every AC3 one — see below                                     |
| 4   | a step's feature flag stops being consulted         | `read` S5 and `complete` S6 (AC4)                                                      |
| 5   | the denominator counts steps nobody was shown       | `read` S5 and S9                                                                       |
| 6   | a step with no authored key is served anyway        | `read` S9                                                                              |
| 7   | the served locale is reported as the one asked for  | `read` S6 (AC7)                                                                        |
| 8   | the spine is listed in the reader's locale          | `read` S6 and `complete` S9 — the fallback and the translation contract, from one edit |
| 9   | any string a client invents is recorded as progress | `complete` S4 and S5 (AC6)                                                             |
| 10  | a switched-off tour type is served anyway           | `read` S4 (AC1)                                                                        |

**Sabotage 3 is the bundle in one line.** Replacing `progress.get(key)` with `progress.get(entry.id)`
— the shortcut the service's own comment exists to refuse — turned **ten of twenty-two** scenarios
red: both happy paths, the feature-flag scenario, both ownership scenarios, and all three
re-authoring ones. It is the clearest evidence available that the two-phase scenarios are earning
their place, because a suite of single-call tests would have reported this implementation as correct.

## Fast check

| Command                                | Result                         |
| -------------------------------------- | ------------------------------ |
| `npm run typecheck`                    | clean, all four tsconfigs      |
| `npx vitest run test/endpoint/account` | 8 files, 153 passed, 1 skipped |
| `npx vitest run test/endpoint/_meta/`  | 21 files, 146 passed           |

`npm run gen:inventory` re-run: both rows complete and no further diff; generated files reverted per
the parallel-round rule. It derived 11 scenarios for the read and 12 for the write.

No benchmark (rule 7). Both routes are benchable and carry no `perf` key.

## Skipped

One scenario, `GET /me/onboarding` S11, against [#916](../../../../issues/916).

No file under `src/` is changed by this branch.
