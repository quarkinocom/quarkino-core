# T7A.2 — sabotage, with the expected failures written down first

Four breaks, each applied to the committed T7A.2 tree and restored with
`git checkout --`, each restore verified against a `sha256sum` taken before the
first one. Nothing was ever restored from a copy.

The set was chosen so the four failing sets separate **four different mistakes**
a future edit could make, rather than proving the same thing four times.

Run each time:

```
npx vitest run test/integration/claim-organization-scope.test.ts \
               test/endpoint/_meta/organization-scope-parent-reads.test.ts
```

Baseline: **17 passed** (5 new + 12 from #688's guard).

---

## Sabotage A — the queue stops narrowing

Deleted the `...claimOrgWhere(...)` spread from `listClaimQueue`'s `where` —
literally the pre-fix state of that one query.

**Predicted, before running: 3 failures.**

| where                             | test                                         | why                                 |
| --------------------------------- | -------------------------------------------- | ----------------------------------- |
| `claim-organization-scope`        | serves one organisation's queue…             | `bounded.rows` comes back with both |
| `claim-organization-scope`        | a filter cannot widen the bound…             | same, through the filtered path     |
| `organization-scope-parent-reads` | every read of a parent-scoped model narrows… | offender: `listClaimQueue`          |

**Got: 3 failed | 14 passed.** Exactly those three, and the guard named the
function:

```
src/services/order/claim/claim.service.ts → listClaimQueue
  [Claim inherits its organisation from Order, via order / orderId]
```

Re-run: 3 failed | 14 passed. Not intermittent.

---

## Sabotage B — the read-one leaks

`requireClaim` back to `findUnique({ where: { id } })`, the shape it had before
this commit.

**Predicted: 3 failures** — the 404 test, the inspect/decide test, and the
offender rule naming `requireClaim`.

**Got: 3 failed | 14 passed**, and the two integration failures say what a leak
says:

```
AssertionError: expected { …(21) } to be an instance of Error
AssertionError: promise resolved "{ …(21) }" instead of rejecting
```

---

## Sabotage C — it refuses, and it is still wrong

The interesting one. `requireClaim` fetches by id and **then** compares:

```ts
if (scope.orgScope !== "all_orgs" && claim.order.organizationId !== scope.organizationId) {
  throw new ForbiddenError({ messageKey: "claim.capability_required" });
}
```

Nothing leaks. Alpha gets no claim of Beta's. Every "does it refuse" assertion
in the file passes on its own terms — and the tests still fail:

```
AssertionError: expected AppError: You do not have permission to p… to match object { statusCode: 404 }
```

**Got: 3 failed | 14 passed**, the same three tests as B for an entirely
different reason. B is _refused or not_; C is _refused, or refused without
confirming the row exists_. A 403 here is an enumeration oracle over other
shops' returns, and the pair is what makes the file able to tell them apart —
`toMatchObject({ statusCode: 404 })` is the assertion rather than a detail of
one.

The offender rule fails here too, which is the point of it: fetch-then-compare
is not a narrowed query no matter how correct the comparison is, and the guard
measures the query.

---

## Sabotage D — the transition leaks

Replaced the admin arm of the transition's `where` with `...{}`.

**Predicted: 2 failures** — the transition test, and the offender rule naming
`transitionClaim`. Two rather than three, because nothing else in the file moves
a claim as an admin.

**Got: 2 failed | 15 passed.**

```
AssertionError: promise resolved "{ claim: { …(21) }, …(4) }" instead of rejecting
src/services/order/claim/claim-transition.service.ts → transitionClaim
```

---

## The four failing sets

|                                  |   A   |  B   |  C   |  D   |
| -------------------------------- | :---: | :--: | :--: | :--: |
| serves one organisation's queue… |  🔴   |  🟢  |  🟢  |  🟢  |
| a filter cannot widen the bound… |  🔴   |  🟢  |  🟢  |  🟢  |
| answers 404, never 403           |  🟢   |  🔴  | 🔴¹  |  🟢  |
| refuses to inspect or decide…    |  🟢   |  🔴  | 🔴¹  |  🟢  |
| refuses to move…                 |  🟢   |  🟢  |  🟢  |  🔴  |
| #688's offender rule             |  🔴   |  🔴  |  🔴  |  🔴  |
| _named by it_                    | queue | read | read | move |

¹ B fails on **rows returned**; C fails on **the status of the refusal**. Same
two tests, two different defects, two different messages.

Every surface has a break that only it detects, and #688's guard — the one built
in the previous commit — independently names the exact function in all four.

---

## Restore

```
git checkout -- src/services/order/claim/claim.service.ts
git checkout -- src/services/order/claim/claim-transition.service.ts
sha256sum -c …/t7a2-baseline.sha256   →  both OK
git status --short                    →  clean
npx vitest run …                      →  17 passed
```
