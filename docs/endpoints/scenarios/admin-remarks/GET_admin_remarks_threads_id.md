---
id: GET /admin/remarks/threads/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/remarks.test.ts
dependsOn:
  - POST /admin/remarks/{targetType}/{targetId}
settings: []
i18n: n/a
notes: "One indexed query, because the root is denormalised onto every row — and the read does not use that to resolve its own argument."
---

# GET /admin/remarks/threads/{id} — a whole conversation in one indexed query

The reason `threadRootId` exists. Every row of a chain carries the FIRST remark's id, so a whole thread
is `WHERE id = ? OR thread_root_id = ?` and never a recursive walk up `parentId`. A conversation of
forty replies is one lookup at any depth.

**Oldest first here, newest first on the record list**, and both are right. A thread is read as a
conversation and needs to start at the beginning; a record's notes are read as a feed and need to start
at what changed.

**The target is re-checked, not the remark.** The handler loads the row, then asserts the row's target is
readable. Holding a remark id is not a way around the record scope, which is what makes `Remark` safe
to classify as instance-global.

## Any remark's id answers the whole thread (#1056)

The endpoint used to treat whatever id it was given as the root. Nothing carries a reply's id as its
`threadRootId`, so asking with a reply's id matched only that reply. Measured on a three-remark thread:

| Asked with     | Was                            | Now                            |
| -------------- | ------------------------------ | ------------------------------ |
| the root's id  | 200, `["one", "two", "three"]` | unchanged                      |
| the reply's id | 200, `["two"]`                 | 200, `["one", "two", "three"]` |

A one-element answer with a 200 was indistinguishable from a real thread that has one remark in it, and
a caller arrives holding a reply's id by the ordinary route: a mention notification carries `remarkId`,
and the remark that mentioned you is usually a reply. The id is resolved to `threadRootId ?? id` after
the target check, which still runs on the remark asked for — a reply is always written on its parent's
own record, so the root is never on a record the caller could not read. A 404 for a non-root id was the
alternative and is worse: the caller's question is legitimate and the answer is available.

## 🔴 The static segment has to win, and the failure would not say so

`/:targetType/:targetId` also matches `/threads/{id}`, with `targetType: "threads"`. Fastify prefers
the static segment, so the thread route wins — but if that ever changed, the answer would be a 404 about
an unsupported target type, which names nothing about the real problem. S5 pins it by asserting the
answer has the thread's shape and not the list's.

## Scenarios

| #   | Given / When                                                        | Then                                                                                   | Class       |
| --- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------- |
| S1  | a root, a reply and a nested reply                                  | 200; all three, oldest first, and no `mentionsNotDelivered` on a read                  | happy       |
| S2  | the same thread, asked with the reply's id, then the nested reply's | 200; the whole thread each time, byte-identical to asking with the root (#1056)        | correctness |
| S3  | an id that never existed                                            | 404                                                                                    | notfound    |
| S4  | a remark on an order belonging to another organisation              | 404, and the note's text does not come back with the refusal                           | security    |
| S5  | any thread                                                          | 200 with `remarks` and no `total` — the static route won, not `/:targetType/:targetId` | contract    |

**Not applicable.** `validation` — the only input is a path id and an unknown one is S3.
`round-trip`, `conflict` — it is a read. `ownership` — as the record list: every operator who may
read the record may read its threads. `list` — a thread is bounded by itself and deliberately
unpaginated; a conversation split across pages is not a conversation. `locale`, `pii`,
`feature-gate`, `ratelimit` — as the sibling reads.

## What the sharp one is sharp about

**S4 asserts the body does not contain the note's text, not only the status code.** The refusal comes
from `assertTargetReadable` after the row has already been loaded into memory, so the text is in hand
at the moment of the refusal. A 404 whose body carried it would still be a 404. The fixture writes the
remark directly through Prisma, because the API would refuse to create it — which is the point.
