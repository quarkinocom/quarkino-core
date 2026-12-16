---
id: GET /admin/remarks/{targetType}/{targetId}
auth: admin
feature: "—"
test: test/endpoint/admin/remarks.test.ts
dependsOn:
  - POST /admin/remarks/{targetType}/{targetId}
settings: []
i18n: n/a
notes: "Pinned first regardless of age, and the sort is the read rather than a sort after it."
---

# GET /admin/remarks/{targetType}/{targetId} — the working memory on one record

What the back office knows about this record, in the order somebody working it wants: **pinned first
regardless of age, then newest**. Both columns are in the index, so the order is the read rather than a
sort applied afterwards — which matters once a long-lived record has accumulated enough notes for the
page to be a window rather than the whole set.

## 🔴 Two refusals, and only one of them is a 404

The distinction is AC1 and it is easy to get backwards.

| The caller                                                            | The answer | Why                                                                                                                                                                                        |
| --------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| does not hold the target's capability                                 | **403**    | The capability check runs before the record is looked up, so nothing about the record is disclosed either way. "You lack this right" is the honest answer and it is independent of the id. |
| holds it, but the record is another organisation's, or does not exist | **404**    | A 403 here would confirm the record is real and merely somebody else's. That is the disclosure the rule exists to prevent.                                                                 |

Writing the first as a 404 would be worse, not safer: an operator who genuinely lacks a right would be
sent to raise a bug about a missing record.

## Scenarios

| #   | Given / When                                                                                           | Then                                                                                                     | Class      |
| --- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | two notes on one record                                                                                | 200; newest first, with each author resolved rather than left as a bare id                               | happy      |
| S2  | an older pinned note and a newer unpinned one                                                          | 200; the pinned one is first — age does not beat the pin                                                 | happy      |
| S3  | three notes, asked two at a time                                                                       | 200; two then one, and `total` is 3 on both pages                                                        | list       |
| S4  | a record nobody has written about                                                                      | 200 with an empty array and `total: 0`                                                                   | list       |
| S5  | `?author=someone`, `?page=0`, `?pageSize=101`                                                          | 400 `REQUEST_VALIDATION` for each                                                                        | validation |
| S6  | an operator holding `content:manage`, asking about a user                                              | 403 — the capability, not the record                                                                     | forbidden  |
| S7  | an operator holding `orders:manage`, asking about another organisation's order                         | 404, never 403                                                                                           | security   |
| S8  | a record id that does not exist                                                                        | 404                                                                                                      | notfound   |
| S9  | a target type that carries no remarks                                                                  | 404 naming the type                                                                                      | notfound   |
| S10 | a guest                                                                                                | 401, before anything about the target is looked at                                                       | unauth     |
| S11 | 🔴 two notes a month apart; `?sort=createdAt`, each date bound, `ids`, `notIds`; then the newer pinned | each applied, `total` counts the filtered set; a pinned note stays first under the caller's sort (#1127) | list       |

**Not applicable.** `round-trip`, `conflict` — it is a read. `ownership` — every operator who may
read the record may read all of its notes; authorship governs editing, not reading, and that is a
deliberate decision rather than an omission: working memory nobody else can see is not working memory.
`locale` — the notes are the operators' own words. `pii` — see the create document; the guarantee
lives in the customer-facing sweep. `feature-gate`, `ratelimit` — the target's capability, at the
shared tier.

## What the sharp one is sharp about

**S2 needs the pinned note to be the OLDER one.** A pinned note that also happens to be newest is
first under either implementation, so a fixture where the pin agrees with the clock cannot tell a
working `ORDER BY isPinned DESC, createdAt DESC` from a plain `createdAt DESC`. The pin has to
contradict the age or the scenario proves nothing.

## 🔴 The declared filters were accepted and ignored (#1127)

The querystring spreads `remarkListContract.queryProperties`, so the document offered `sort`, both
date bounds on `createdAt` and `updatedAt`, `ids` and `notIds`. `listRemarks` read the page only.
S11 asserts each of them. It then pins the NEWER note and asks for oldest first. The pin still wins,
because it marks the note the team agreed everybody reads first, and a caller's sort orders the notes
within it, never across it.
