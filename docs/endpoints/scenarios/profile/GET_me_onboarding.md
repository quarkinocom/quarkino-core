---
id: GET /me/onboarding
auth: user
feature: "—"
test: test/endpoint/account/me-onboarding.test.ts
dependsOn: []
settings: []
i18n: per-locale, with the served locale REPORTED on each step
notes: "The tour is content, so this endpoint's contract is a contract across time: what happens to progress when the tour is re-authored."
---

# GET /me/onboarding — scenarios

- **Auth:** user — nothing in the request names a person, so the session is the only actor
- **Test:** `test/endpoint/account/me-onboarding.test.ts`

## The interesting failures are not in one response, they are between two

Most endpoints can be wrong inside a single call. This one is mostly wrong **across time**: the
tour is edited after people have walked it, and the question is whether their progress survives.
Progress is recorded against the authored `step_key`, never against an entry id, and from that one
choice the whole contract follows — re-authoring keeps progress, translating keeps progress, a new
step is incomplete for everybody including people who finished, and a removed step leaves a harmless
orphan row that comes back to life if the step is re-added.

So the scenarios here are mostly **two-phase**: read the tour, change the content the way an editor
would, read it again, and assert what moved and what did not. A single-call test of this endpoint
would be green against an implementation keyed on entry ids, which is the exact mistake the design
refuses.

## An empty tour is a state, not an error (AC 1)

No `tour` content type, an inactive one, or a type with no published steps: 200 with
`{ steps: [], completedCount: 0, totalCount: 0 }`. A 404 would make every first-run panel
special-case the most ordinary state an instance can be in — nobody has written a tour yet. Three
separate scenarios, because the three causes are three different code paths and only one of them is
the one a fixture naturally produces.

## The default locale is the spine, and the fallback says so (AC 7)

The list of steps and their order come from the **default-locale** rows; each step is then resolved
into the reader's locale one at a time. Listing in the reader's locale instead would make the tour
_shorter_ in an under-translated language rather than falling back, which is a silent hole in an
onboarding rather than a visible gap.

Each step reports the locale it was actually served in. That field is the whole of AC 7: a step that
fell back is visible as such to the client, rather than looking translated. The scenario asserts a
mixed tour — one step translated, one not — and reads both the step-level `locale` values and the
envelope's echoed request locale, which are deliberately different things.

## A disabled feature shortens the denominator too (AC 4)

A step naming a feature that is off is absent **and** excluded from `totalCount`, so the tour can
always reach completion. A tour stuck at four of five because the fifth step is about a feature this
instance does not have is a progress bar that never fills, which is worse than no progress bar. An
unknown feature key counts as disabled, so a typo hides a step rather than pointing a new operator
at a surface that does not exist.

## 🔴 A stated decision, overridden one layer down

The response schema says the tour is deliberately not paginated — "a tour is one ordered whole a
client renders in sequence… the bound is authorial". The spine is then read with `listEntries` and
no `take`, and that helper ends with `take: params.take ?? 20`. So a tour is silently truncated at
twenty steps: the twenty-first is invisible, `totalCount` counts only what was shown so the tour
still reaches 100 percent, and `completeOnboardingStep` checks the same truncated spine and answers
404 for a step the editor can see in the panel.

Filed as [#916](../../../../issues/916). It is latent — no instance has twenty steps today — and it
was found by asking what the endpoint does at its own stated boundary rather than by anybody hitting
it. The failure mode when it arrives is the bad kind: no error, and an editor who cannot see why the
step they wrote does not appear.

## Scenarios

| #   | Given / When                                                                          | Then                                                                                                                   | Class        |
| --- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------ |
| S1  | Three published steps, none completed                                                 | 200; the steps in authored order with their keys, titles, bodies and targets; counts 0 and 3                           | happy        |
| S2  | A **different input**: one step already completed                                     | that step `completed: true` with its timestamp; `completedCount` 1                                                     | happy        |
| S3  | 🔴 No `tour` content type at all (AC1)                                                | 200 and an empty tour — never a 404                                                                                    | happy        |
| S4  | 🔴 The type exists but is inactive, then exists with only DRAFT steps (AC1)           | 200 and an empty tour, twice                                                                                           | happy        |
| S5  | 🔴 A step naming a disabled feature, and one naming a feature nobody registered (AC4) | both absent, and `totalCount` counts neither — the tour can still reach 100%                                           | feature-gate |
| S6  | 🔴 A step translated to fa beside one that is not, read as fa (AC7)                   | the translated step reports `locale: "fa"`, the other reports the default — and the envelope echoes what was asked for | locale       |
| S7  | 🔴 Another account has completed every step                                           | this caller's tour is untouched: nothing complete, no timestamps (AC5)                                                 | ownership    |
| S8  | No credentials, then a garbage token                                                  | 401 twice, and no `details.fields`                                                                                     | unauth       |
| S9  | 🔴 A step whose `step_key` is blank or missing                                        | omitted entirely — a step that cannot carry progress is not a step                                                     | happy        |
| S10 | 🔴 The whole serialised body (AC5)                                                    | no user id, no account address, no entry id — the response names no person and no row                                  | pii          |
| S11 | 🔴 A tour of twenty-one authored steps                                                | all twenty-one, and the last one completable; only twenty arrive — `skip`ped, see [#916](../../../../issues/916)       | happy        |

**Not applicable:** `validation` — there is no input beyond the session and `Accept-Language`.
`forbidden` — every signed-in account has exactly one tour, its own; there is no capability above
that. `round-trip`, `conflict` — no write. `list` — a tour is one ordered whole, not a page; the
schema deliberately carries no pagination. `notfound` — the tour always exists, even when empty.
`ratelimit` — not limited.
