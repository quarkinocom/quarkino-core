# T30.76 — Internal remarks

Closes #645.

Five endpoints. The back office's working memory: a note against a record, attributed, and never visible
to a customer. The bundle's own framing is that this feature has exactly one catastrophic risk — an
internal remark reaching a customer payload — plus the authorship rules and a thread read that must stay
one query.

## 🔴 Ten tests existed and the registry could see none of them

`remarks.test.ts` already covered all five acceptance criteria: the schema carrying no contact columns,
the thread root denormalised however deep, pinned-first, author-only editing, and the 404-not-403
distinction including the cross-organisation case. Its describe title was `admin remarks`. No endpoint
in it, so `conventions.test.ts` read zero and all five showed as untested.

`remark-mentions.test.ts` is the same — `who gets told (AC1, AC4, AC5)` and four siblings, none of which
begins with a method and a path.

**Seventh and eighth instance of this shape**, after `link-check`, `short-links`, `redirects`,
`not-found-collector`, `labels` and `label-operators`. The generated "Current state" line on these issues
says "N already reached by a test under `test/endpoint/`", which is true and reads as covered, while the
matrix says untested. A lane that trusts either one is wrong.

## Five scenario documents

33 scenarios: 7 for the create, 10 for the record list, 5 for the thread read, 7 for the edit, 6 for the
delete.

## The tests

`test/endpoint/admin/remarks.test.ts` — **10 kept and regrouped, 22 appended, 32 total**, in five
endpoint-titled describes nested inside the existing suite. The tests belonging to other bundles'
endpoints — the two privacy-export assertions and the schema sweep — stay in the outer describe.

What was genuinely missing rather than merely invisible: **`GET /admin/remarks/threads/{id}` had no test
of its own at all**, reached only incidentally by the thread-root assertion. Neither write asserted its
round-trip. There was no 400 anywhere, no 401 anywhere, no pagination, no empty set, and no delete
happy path.

## The acceptance criteria

| AC                                                                 | Verified by                            | Holds |
| ------------------------------------------------------------------ | -------------------------------------- | ----- |
| 1 — reached through a target, gated on its capability, 404 not 403 | list S6–S9 · create S5, S6 · thread S4 | yes   |
| 2 — a reply carries the FIRST remark's id                          | create S2 · thread S1                  | yes   |
| 3 — pinned first regardless of age, from the index                 | list S2                                | yes   |
| 4 — only the author may edit or delete                             | edit S2 · delete S2                    | yes   |
| 5 — no contact columns, asserted against the schema                | the existing schema assertion          | yes   |

AC1's two refusals are different on purpose and the document says why. Lacking the capability is a
**403**, because the check runs before the record is looked up and the answer is independent of the id.
Holding it and missing the record — wrong organisation, or no such row — is a **404**, because a 403
there would confirm the record is real and merely somebody else's.

## Defects found

| Issue | Sev | What                                                                                                                                                                                                                                                                                                                                                                      |
| ----- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #1056 | low | The thread read treats whatever id it is given as the root. Nothing carries a reply's id as its `threadRootId`, so asking with a reply's id answers 200 with a thread of **one**. Indistinguishable from a real single-remark thread, and a mention notification carries `remarkId` — which is exactly how a caller arrives holding a reply's id.                         |
| #1057 | low | The comment above `loadOwn` argues that editing is "the author's, **or a manager's**", and that anything narrower would strand a note nobody but its author can correct. Both callers do exactly the narrower thing three lines below. The code is right and matches AC4; the comment describes the opposite of the decision, sitting above the check that implements it. |
| #1058 | low | An empty `PATCH` body is accepted: `updateRemarkBodySchema` has no `minProperties`, so `{}` is a 200 and a write that advances `updatedAt` without changing a column. Twelve PATCH bodies in this codebase declare `minProperties: 1`; this is the exception and nothing records it as a decision.                                                                        |

All three asserted as the code behaves, in scenarios named after the issue. Nothing is skipped and no
product behaviour was changed.

#1057 is the one worth arguing for. It changes no runtime behaviour, and it is filed because a comment
that argues against its own code is a latent regression with a plausible justification already attached:
read the comment, see the check, conclude the check is the bug. The concern it raises — a note by a
departed operator that nobody can ever correct — is real and deserves its own decision rather than a
contradiction.

## Sabotage

Ten sabotages, each at an anchor asserted unique and restored with `git checkout -- <path>`. **All ten
red.**

| Sabotage                                              | Scenario  | Result |
| ----------------------------------------------------- | --------- | ------ |
| the pin stops beating the clock                       | list S2   | red    |
| the capability refusal becomes a not-found            | list S6   | red    |
| the target lookup stops narrowing to the organisation | list S7   | red    |
| a reply carries its parent instead of the thread root | create S2 | red    |
| the parent lookup stops being bound to this record    | create S4 | red    |
| anybody who can read the note may edit it             | edit S2   | red    |
| anybody who can read the note may delete it           | delete S2 | red    |
| the thread read stops following the denormalised root | thread S1 | red    |
| the author is no longer resolved onto a row           | list S1   | red    |
| the thread read stops re-checking the target          | thread S4 | red    |

The edit and the delete are separate sabotages on purpose: the author check is written out twice, once
in each function, so removing one leaves the other standing and a single scenario covering both would
report the surviving half.

Two fixture choices are what make their scenarios non-vacuous, and both are recorded in the documents. The
pinned remark has to be the **older** one, or a plain `createdAt DESC` passes. The cross-organisation
thread fixture is written directly through Prisma, because the API would refuse to create it — which is
the point of the scenario.
