# T30.150 — The refund-attempt desk: settling money that left with no answer

Closes #783

The two endpoints already had a strong test file — 17 scenarios covering seven of the eight
acceptance criteria, and the eighth deliberately placed in the integration suite where the criterion
says it belongs. What was missing was the two scenario documents.

**No defects filed.** I ran the sabotage set before writing the documents, to check the existing
suite was green for the right reasons rather than by luck. It was.

## What is here

| File                                                                                      |                                                |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `docs/endpoints/scenarios/admin-refund-attempts/GET_admin_refund-attempts.md`             | 8 scenarios                                    |
| `docs/endpoints/scenarios/admin-refund-attempts/POST_admin_refund-attempts_id_resolve.md` | 12 scenarios                                   |
| `test/endpoint/admin/refund-attempts.test.ts`                                             | two describes renamed to claim their endpoints |

## Sabotage runs

Four, each at an anchor asserted unique and restored with `git checkout -- <path>`.

| #   | The break                                                 | Went red                                                                           |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| R1  | the organisation narrowing removed from the attempt query | both organisation scenarios                                                        |
| R2  | `answeredAt` stamped alongside `resolvedAt`               | the who/when/evidence scenario                                                     |
| R3  | resolving gated on `orders.update`                        | **nothing — 17 skipped**: the capability does not exist, so the app failed to boot |
| R3b | resolving gated on `orders.list`, the reading grant       | the separation-of-duties scenario                                                  |

R3 is worth recording as a near miss. A sabotage that stops the application booting reports _every_
test as skipped, and a skipped suite is not a passing suite — but it is also not the red I was
looking for, and "17 skipped" scrolls past looking like a result. The distinguishing question is the
same one as always: did the scenario I meant to break go red? Re-aimed at a capability that does
exist, and that `orders:manage` really covers, it did.

## Where the concurrency case lives, and why the criterion says so

Criterion 4 asks that two operators resolving the same attempt release the claim once, and adds the
instruction in its own words: **"raced at the service rather than through two injections — two
requests serialise on the pool and pass against any implementation."**

That is already satisfied — `test/integration/refund-resolution.test.ts` races it at the service —
and it is worth flagging because I measured the same effect independently in T30.136 earlier today,
where eight concurrent injected requests failed to distinguish an insert-and-catch from a
check-then-insert over three consecutive runs. The criterion's author had reached the conclusion
before me. Two independent arrivals at the same finding is a good reason to treat it as a rule
rather than an anecdote: **a race a test cannot lose is not evidence.**

## What the documents record that the tests could not

Three things that are decisions rather than assertions, and would otherwise be re-derived:

- **The asymmetry reads backwards.** FAILED releases the claim and lowers `refundedCents`; SUCCEEDED
  moves nothing. "The operator confirmed it" sounds like the case that should change a number, and
  it is the one where nothing changes. A test of the FAILED path alone passes against an
  implementation that releases on either answer, which is why both are asserted.
- **The absent default is the design.** `stalePendingMinutes` has no default and its absence
  _excludes_ PENDING rather than including it wholesale, because a refund claimed seconds ago is a
  call still in flight. The scenario proving it needs a freshly claimed attempt in the fixture — with
  no PENDING row present, omitting the parameter proves nothing.
- **Nothing else checks the organisation boundary.** `OrderRefundAttempt` is `scoped("Order")`, so it
  has no organisation column, and both organisation guards derive their model sets from
  `scopingColumns()` — which yields only models that have one. Neither examines this model at all
  (#688). These two scenarios are the entire defence, which is why the corpus is asserted before the
  verdict: a fixture that silently built one organisation returns the same green forever.

## The acceptance criteria

| AC                                                              | Where                                        |                                                    |
| --------------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------- |
| 1 — FAILED releases and lowers; SUCCEEDED moves nothing         | resolve S1, S2                               | ✅ both cases                                      |
| 2 — actor, timestamp, evidence, and `answeredAt` still null     | resolve S3                                   | ✅ asserted together                               |
| 3 — an already-terminal attempt refused by message key          | resolve S6, S7                               | ✅ both terminal outcomes                          |
| 4 — two operators release the claim once, raced at the service  | `test/integration/refund-resolution.test.ts` | ✅ where the criterion places it                   |
| 5 — every ERROR, and PENDING only past the threshold            | queue S2, S3                                 | ✅ with a fresh attempt that must not appear       |
| 6 — `orders:manage` refused, the resolution grant allowed       | resolve S8, S9                               | ✅ both operators built, not read from a catalogue |
| 7 — another organisation absent and 404, corpus asserted first  | queue S7, resolve S11                        | ✅                                                 |
| 8 — an operator-entered reference is `OPERATOR`; no shop tokens | resolve S4, queue S5                         | ✅                                                 |

## The check

```
npm run typecheck                       4 tsconfigs, clean
npx vitest run test/endpoint/admin       56 files, 892 tests passed
npx vitest run test/endpoint/_meta/      21 files, 146 tests passed
```

`perf` is omitted from both documents' front-matter.
