# T30.135 — A person's own notification preferences

Closes #777

Two endpoints that already had twenty endpoint tests, and the suite was good — it covered eight of
the ten acceptance criteria properly, including the load-bearing refusal. What was missing was the
two scenario documents, three sharpenings, and a sabotage run.

**No defects filed.** Every guard held. The bundle's finding is about one of my own tests.

## What is here

| File                                                                    |                                                                                          |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `test/endpoint/account/notification-preferences.test.ts`                | 20 → 22 tests; three widened, two added, both describes renamed to claim their endpoints |
| `docs/endpoints/scenarios/profile/GET_me_notification-preferences.md`   | 11 scenarios                                                                             |
| `docs/endpoints/scenarios/profile/PATCH_me_notification-preferences.md` | 13 scenarios                                                                             |

## 🔴 A sabotage caught my own new test asserting the wrong layer

The one worth reading.

Criterion 5 asks that a bad entry be named **by its index**, so a client posting eighteen switches is
not left guessing. I added a scenario putting a bad entry at index 2 behind two good ones, because a
validator that reports the first path it built rather than the failing one is indistinguishable from
a correct one as long as every test sends a single-entry list — and single-entry lists are what one
naturally writes.

Then I forced every service-level refusal to report `preferences.0`. **My new test stayed green.**

The reason is a layer boundary I had not thought about when choosing the fixture. I used an unknown
group key as the bad entry, and an unknown group key never reaches the service at all — the body
schema's enum rejects it at the edge with 400. So the test was asserting AJV's index reporting, and
would have gone on passing while the service's own numbering was wrong. It was green, it looked like
it tested the criterion, and it tested a different component.

Retargeted at a mandatory group — a **known** key the service refuses with 422 — it catches the
sabotage. The reasoning is written into the test, because the next person choosing a fixture for this
file faces the same fork.

This surface enforces its closed vocabulary at two layers and two status codes, and that is what
made the mistake easy:

- **400 `REQUEST_VALIDATION`** — the word is not in the vocabulary. Unknown group key, channel kind
  or cadence, refused by the body schema's enums.
- **422** — the word is real and you may not do that with it. A mandatory group, a channel the group
  does not route to, a digest cadence on a group that is never digested.

Both are recorded in the PATCH scenario document, because "which layer refuses this" is now the first
question to ask before writing a fixture here.

## Sabotage runs

Six, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| #   | The break                                                      | Went red                                                           |
| --- | -------------------------------------------------------------- | ------------------------------------------------------------------ |
| N1  | a mandatory group is accepted and quietly dropped              | the mandatory refusal, and the batch refusal                       |
| N2  | the good entries are saved before the refusal is thrown        | the batch refusal — a partial write                                |
| N3  | every service refusal reports index 0                          | the batch refusal — **and not my new S9**, until it was retargeted |
| N3b | the same, after retargeting S9                                 | both                                                               |
| N4  | a digest cadence on an undigested group is stored              | the cadence refusal                                                |
| N5  | a switch may be stored for a channel the group never routes to | the channel refusal                                                |

## The three sharpenings

- **Criterion 9 is a biconditional, not two examples.** `mandatoryReason` must be present exactly
  when `mandatory` is true. The existing test asserted it for `account_security` and
  `order_lifecycle`; it is now asserted over every group in the vocabulary, with a non-vacuity check
  that the vocabulary holds one of each — a biconditional over a set with one side empty proves
  nothing.
- **Criterion 5's schema-edge refusals name their field.** The existing test asserted only the 400
  status for the three unknown-word cases. Each now asserts `preferences.0.<field>` is named.
- **Criterion 1 is an absence, and is asserted as one.** Neither route carries a path parameter, so
  there is no ownership check to forget. The new scenario asserts that structurally against the
  registered routes, then behaviourally from the other side: a `userId` in the query string is
  ignored and a `userId` in the body is a 400, and the other person's stored answer is untouched.

## The acceptance criteria

| AC                                                                     | Where               |                                    |
| ---------------------------------------------------------------------- | ------------------- | ---------------------------------- |
| 1 — no route parameter naming a person                                 | GET S2 / PATCH S4   | ✅ added                           |
| 2 — a mandatory group refused, named, nothing written                  | PATCH S6            | ✅ already there, all three halves |
| 3 — marketing OFF by default, a partial patch does not switch it on    | GET S5 / PATCH S3   | ✅ over the stored rows            |
| 4 — defaults for a person with no rows, and reading creates none       | GET S1, S3          | ✅                                 |
| 5 — unknown group, channel and cadence each named by index             | PATCH S8, S9        | ✅ widened, and S9 retargeted      |
| 6 — a channel a group never routes to: absent, and refused             | PATCH S10           | ✅ both halves                     |
| 7 — a cadence on a never-digested group is refused                     | PATCH S11           | ✅                                 |
| 8 — operator-audience groups absent entirely                           | GET S4              | ✅                                 |
| 9 — labels in the negotiated locale; `mandatoryReason` iff `mandatory` | GET S6, S10         | ✅ biconditional widened           |
| 10 — a guest is 401 on both                                            | GET S11 / PATCH S13 | ✅                                 |

## The check

```
npm run typecheck                      4 tsconfigs, clean
npx vitest run test/endpoint/account    7 files, 133 tests passed
npx vitest run test/endpoint/_meta/     21 files, 146 tests passed
```

Both describes were renamed to `METHOD /path — …` so `conventions.test.ts` reads the endpoints out
of them; the file already contains a round-trip marker, so the write-endpoint rule is satisfied.
`perf` is omitted from both documents' front-matter — benchable, unbenched.
