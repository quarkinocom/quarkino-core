# T7A.2b — sabotage, and the one that found a hole in the test

Four breaks against the committed T7A.2b tree, each predicted by name before it
ran, each restored with `git checkout --` and verified against a `sha256sum`
taken first. Nothing was restored from a copy.

Run each time:

```
npx vitest run test/integration/reservation-organization-scope.test.ts \
               test/endpoint/_meta/organization-scope-parent-reads.test.ts
```

Baseline: **17 passed** (5 + 12).

---

## Sabotage E — the hold list stops narrowing

Deleted the `...holdOrgWhere(…)` spread from `listHoldsForAdmin`.

**Predicted: 3** — the list test, the filter test, and the offender rule naming
`listHoldsForAdmin`. **Got: 3 failed | 14 passed.**

```
src/services/cart/reservation-admin.service.ts → listHoldsForAdmin
  [Reservation inherits its organisation from Cart, via cart / cartId]
```

---

## Sabotage F — the action loader stops narrowing

`loadActiveHold` back to `findUnique({ where: { id } })`.

**Predicted: 3** — extend, release, and the offender rule naming
`loadActiveHold`. **Got: 3 failed | 14 passed**, both HTTP failures reading
`expected 200 to be 404`: the route answered the stranger.

---

## Sabotage G — the convert route stops narrowing

Same, in `convertHoldToDraft`.

**Predicted: 2** — the convert test and the offender rule. Two rather than three
because nothing else in the file converts. **Got: 2 failed | 15 passed.**

The failure message carried something unasked for and worth keeping:

```
promise resolved "{ organizationId: 'org_root', … }" instead of rejecting
```

That is the draft, created while acting as **Alpha**, sitting in **root**. It is
the thread that became [#707](https://gitlab.example.com/quarkino/themes/quarkino-core/-/issues/707).

---

## Sabotage H — the plausible WRONG fix, and the only one the guard could not see

`holdOrgWhere` narrows through the **declared** parent instead:

```ts
return { cart: whereForOrg(orgScope, organizationId) };
```

This is what a careful reader would write. `Reservation: scoped("Cart")` says
`cart`, and `parentScopeHelpers` accepts it as narrowing form 3 without argument.

**#688's guard stayed green — 12 of 12.** It cannot tell a correct narrowing
from a wrong one; it asks whether a bound exists, not whether it is the right
one. Only the two-organisation test can, and only because of its controls:

| test                           | first run of H | after the missing control was added |
| ------------------------------ | -------------- | ----------------------------------- |
| lists one organisation's holds | 🔴 `[]`        | 🔴                                  |
| a status filter narrows inside | 🔴 `[]`        | 🔴                                  |
| refuses to extend              | 🔴 404 ≠ 200   | 🔴                                  |
| refuses to release             | 🔴 404 ≠ 200   | 🔴                                  |
| refuses to convert             | 🟢 **passed**  | 🔴                                  |
| #688's offender rule           | 🟢 passed      | 🟢 passed                           |

`cartId` is null on a draft-held hold and nulled on an orphaned one, so a `cart`
clause hides both from the organisation that owns them — the desk shows nothing
and every refusal is still a refusal. **A leak fixed by hiding rows from their
owner passes every test that only checks that a stranger is refused.**

### What H actually found

The convert case **passed under H**, because it asserted only that the stranger
was refused. "Refused" and "found nothing" are the same 404, and nothing in that
test separated them. Every other case had a positive control — Beta acting on
Beta's own hold through the identical request — and convert did not.

So the control was added: Beta converts its own hold onto a Beta draft and the
row moves. H was then re-run against the strengthened file: **5 failed | 12
passed**, the whole integration file red and the guard still green.

That is the point of the exercise. The sabotage did not confirm the test; it
found the one case where the test was weaker than it looked.

---

## The four failing sets

|                                |  E  |  F  |  G  |  H  |
| ------------------------------ | :-: | :-: | :-: | :-: |
| lists one organisation's holds | 🔴  | 🟢  | 🟢  | 🔴  |
| a status filter narrows inside | 🔴  | 🟢  | 🟢  | 🔴  |
| refuses to extend              | 🟢  | 🔴  | 🟢  | 🔴  |
| refuses to release             | 🟢  | 🔴  | 🟢  | 🔴  |
| refuses to convert             | 🟢  | 🟢  | 🔴  | 🔴  |
| #688's offender rule           | 🔴  | 🔴  | 🔴  | 🟢  |

E, F and G separate the three surfaces. **H is the row that matters**: the only
break the structural guard cannot see, and the only one that is a plausible
mistake rather than a deletion.

---

## Restore

```
git checkout -- src/services/cart/reservation-admin.service.ts
git checkout -- src/services/order/order-desk.service.ts
sha256sum -c …/t7a2b-baseline.sha256   →  both OK
npx vitest run …                       →  17 passed
```
