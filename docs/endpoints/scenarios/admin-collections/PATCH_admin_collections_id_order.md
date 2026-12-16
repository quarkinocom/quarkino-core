---
id: PATCH /admin/collections/{id}/order
auth: admin
feature: "—"
test: test/endpoint/admin/collection-order.test.ts
dependsOn:
  - GET /admin/collections/{id}
  - GET /admin/collections/{id}/items
settings: []
i18n: n/a
notes: "One request carrying the WHOLE arrangement, under an optimistic version claim. Total or refused — an order applied to the rest is the failure this endpoint exists to prevent."
---

# PATCH /admin/collections/{id}/order — scenarios

- **Auth:** admin · **Permission:** `collections.edit`, reached by `content:manage` · **Tier:** `authenticated-write`, keyed by actor

## Two files, and the split is deliberate

`test/integration/collection-reorder.test.ts` is the better test of the **mechanism** and it stays.
It counts write statements, it runs two genuinely overlapping transactions, and it proves the
two-pass rewrite is _needed_ by watching the naive single-pass swap be refused by the database. None
of that is visible from the wire.

`test/endpoint/admin/collection-order.test.ts` is the **contract**: the envelope and the code of
each refusal, the classes every endpoint owes, and the round-trip a client actually sees. B-AC2 also
requires this document's `test:` to point under `test/endpoint/`, and the generator refuses a path
outside it.

Where the two touch — the stale-version 409 — the endpoint file asserts the envelope and the
integration file asserts that nothing moved. Recorded here so the next reader does not delete one as
a duplicate of the other.

## Total, or refused

`itemIds` names **every** member exactly once. An arrangement that omits one is refused rather than
applied to the rest, and that is what makes a full-replacement endpoint safe to offer at all: the
alternative silently drops whatever it omitted, and the editor's evidence is a rail that looks
almost right.

The three failures are three different editorial mistakes and get three different sentences — an
item left out, an item named twice, an item that is not in this collection. All three are **400
`BAD_REQUEST`, not `REQUEST_VALIDATION`**, because none of them is a schema failure: the body is
well formed and the arrangement is wrong about the world. A reader expecting `details.fields` here
should not find them, and the reason is that there is no field to name.

## The version claim, and what it does _not_ cover

`version` is the collection's `updatedAt` as an opaque token. `claimVersion` is a single
`UPDATE … WHERE updated_at = $expected` and a row count of one, which is what makes the claim atomic
with the rewrite rather than a read-then-write.

Two things follow that a reader should have before trusting it:

- **A scalar edit spends it.** Renaming a rail bumps `updatedAt`, so a reorder read before the
  rename gets a 409. That is conservative in the safe direction and the sentence is true — _"This
  collection changed since you read it"_, not _"the order changed"_. Considered and **not filed**: a
  version scoped to the arrangement would need a second column and would answer a question nobody
  has asked. Scenario 8 pins the message, because a message claiming the **order** changed _would_
  be a defect.
- **Adding or removing a member does not bump it**, because neither write touches the collection
  row. So the version is not what stops a blend when the membership moved underneath a dragging
  editor — the **totality check** is: an arrangement that named the old five members of a rail that
  now has six is refused as incomplete, and one naming a member that has since been removed is
  refused as a stranger. Analysed and dismissed rather than filed: every reachable interleaving is
  refused by one of the two guards, and the only case both let through is a membership change that
  leaves the id-set identical, which has nothing to lose. It is written down because a test that
  believed the version was the guard would pass for the wrong reason.

## Scenarios

| #   | Given / When                                         | Then                                                                                              | Class                |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------- |
| 1   | An arbitrary permutation of four                     | 200; positions read back `0..3` in the submitted order; a **new** `version`; an audit row         | happy · round-trip   |
| 2   | A **reversal** of five                               | 200 and the reversed order — the arrangement every intermediate position collides on              | happy · round-trip   |
| 3   | An **empty** collection with `itemIds: []`           | 200, and the claim is still spent — a caller cannot keep a stale version alive by sending nothing | happy                |
| 4   | An arrangement that **omits** a member               | 400 `BAD_REQUEST`; nothing moved                                                                  | validation           |
| 5   | One naming a member **twice**                        | 400, a **different** sentence; nothing moved                                                      | validation           |
| 6   | One naming a member of **another** collection        | 400, a third sentence; nothing moved                                                              | validation           |
| 7   | A spent `version`                                    | 409 `CONFLICT`; the stored order is the winner's                                                  | conflict             |
| 8   | A `version` spent by a **rename**                    | 409, and the message says the _collection_ changed, not the order                                 | conflict             |
| 9   | `version: "not-a-date"`, or missing, or no `itemIds` | 400 `REQUEST_VALIDATION` with `details.fields` naming it                                          | validation           |
| 10  | An undeclared property (`positions`)                 | 400 — refused, not ignored; nothing moved                                                         | validation           |
| 11  | No credentials, and a garbage token                  | 401 both, and nothing moved                                                                       | unauth               |
| 12  | An operator without `content:manage`                 | 403, and nothing moved                                                                            | forbidden            |
| 13  | 🔒 Another organisation's collection                 | 404, **identical** to a made-up id                                                                | ownership · notfound |
| 14  | A 409 with `Accept-Language: fa`                     | the Persian refusal and `Content-Language: fa`                                                    | locale               |
| 15  | Any 200                                              | no credential material, no `items` array, `itemCount` correct                                     | pii                  |
| 16  | Posts past the ceiling from one actor                | 429 in the house envelope with `retry-after`                                                      | ratelimit            |

**Not applicable:** `list`, `feature-gate`.

## Scenario 16 is the area's one rate-limit assertion

Every write in this area shares `authenticated-write` keyed by the **actor**, so one scenario per
endpoint would be one assertion about the same limiter five times. It lives here because this is the
endpoint a dragging UI can fire fastest. The file lowers `RATE_LIMIT_MAX` at module scope and mints
a fresh operator per test, which is what keeps the budget per-test rather than shared — the tier is
keyed by actor, so a new actor is a new bucket.

## What the lenses found

**🖥 UI** — _claim: a drag-and-drop panel cannot send the whole arrangement on every drop._ Dismissed
with the measurement behind it: the rewrite is two statements regardless of size, and the integration
file asserts the same statement count for 10 items and for 200. The alternative — position deltas —
is N requests, and a dropped one leaves an order nobody arranged.

**🧭 UX** — _claim: three different 400s for "your order is wrong" is three error strings a panel has
to map._ Survived as three scenarios rather than a change: they are three different mistakes and a
panel that showed one sentence for all three would be telling an editor to re-drag when the real
answer is "reload, somebody added something".

**🛠 Operator** — _claim: a 409 an editor cannot act on is a dead end._ Dismissed: the message says
reload and apply again, and the new `version` is in the 200 they get next.

**👤 Customer** — nothing survived; a visitor never reaches this endpoint. What they do see is the
rendered order, which is why scenarios 4–6 assert **nothing moved** as well as the status.

**🔐 Super-admin** — _claim: the reorder is the one write here that could be used to probe another
tenant, because it takes two id spaces (`{id}` and `itemIds`)._ Survived and became scenarios 6 and
13: an item of another collection is a 400 about the arrangement and a collection of another
organisation is a 404 identical to a made-up id, so neither id space answers a question about what
exists elsewhere.
