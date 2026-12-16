# T30.86 — The order desk's lookups

Closes #566

Seven endpoints: the three desk searches, and the hold desk's list with its three actions. Scenario
documents under `docs/endpoints/scenarios/admin-orders/` and the new
`docs/endpoints/scenarios/admin-reservations/`, tests in
`test/endpoint/admin/order-desk-lookups.test.ts`.

## The audit again found thorough coverage, and four criteria it does not reach

`order-desk-lookups.test.ts`, `order-desk-holds.test.ts` and `order-desk-hold-actions.test.ts` are
between them about thirty-five scenarios deep on this surface. Six of this bundle's ten acceptance
criteria are already asserted there and are referenced rather than rewritten.

**Four are not**, and each is a case where the existing assertion proves something adjacent:

| AC  | what is asserted today                     | what the criterion asks                                                                       |
| --- | ------------------------------------------ | --------------------------------------------------------------------------------------------- |
| 2   | the customer summary's key list            | **which layer** controls it — "relax `additionalProperties` and watch a field appear by name" |
| 6   | the address list is scoped to its customer | a customer with none and a customer who does not exist answer **identically**                 |
| 7   | the customer search trips a limit          | it is limited **more tightly** than the piece search                                          |
| 8   | the guest holder carries no cart token     | the holder **shape is closed**, so a `cart` object cannot arrive by accident                  |

## 🔴 AC2 — the schema is the control, and a mapper leak is invisible

Two candidates, both narrow today: `lookupCustomers` selects five columns,
`deskCustomerLookupResponseSchema` declares seven and closes the shape. A key enumeration passes
whichever one is doing the work, which is why the criterion names the experiment instead of the
assertion.

| Change                                                    | Result                                        |
| --------------------------------------------------------- | --------------------------------------------- |
| the select **and** the mapper carry `locale` and `status` | **nothing leaks** — the key list is unchanged |
| that, **plus** `additionalProperties: true` on the item   | `locale` and `status` appear **by name**      |

**Third surface in this programme where the schema turned out to be the guard and the mapper was
not** — shipping carriers in T30.42, payment methods in T30.49, now this. Three is enough to stop
calling it an incident: on this codebase, a widening of a select or a mapper cannot put a field on
the wire, and a sabotage aimed at the mapper alone will report a guard that does not exist as
working.

## 🔴 AC8 — two assertions on one response, and neither subsumes the other

The hold list asserts both a body-wide search for the guest cart token and an enumeration of the
holder's keys. That reads like redundancy. Two sabotages settled it:

| Leak                                           | body search                                 | key list                         |
| ---------------------------------------------- | ------------------------------------------- | -------------------------------- |
| a `cart` object added to the holder            | **misses it** — the select carries no token | catches it                       |
| the token placed in the declared `email` field | catches it                                  | **misses it** — no key was added |

One is about the **shape**, the other about the **value**. The obvious tidy-up would have removed
exactly half the protection, and which half depends on the mistake somebody makes later. Worth
stating generally: **"assert the shape, not the literal" is a rule about which assertion is stronger
when you can only have one — it is not a reason to drop the literal when you can have both.**

There are three layers here and the service's own docblock names the first: the select list is
explicit "rather than an `include: { cart: true }`", the mapper describes the holder, the schema
closes the shape. The token is kept out by the **select**.

## 🔴 AC7 — a comparison needs both numbers

The existing coverage hammers the customer endpoint forty times and asserts that some call was
refused. That is true of **any** limit whatever, including two limits set to the same number — which
is the configuration this criterion exists to forbid. It is the same shape as T30.14's finding that
two limits set to one number cannot be told apart by a test that trips both, arrived at from the
other side.

Measured with a fresh operator per endpoint: **30 against 60**. Setting the customer search to 60
prints _"the customer search allowed 60 and the piece search 60"_ and turns it red, while the
existing assertion would still pass.

A fresh operator per measurement is not tidiness. The limiter keys on the actor and lives in
**Redis**, which `resetDatabase()` does not clear, so a budget spent earlier in the file would still
be spent. The premise — that the budget really is the operator's and not the deployment's — is
asserted as its own scenario, because if it were not, the comparison would be measuring the order of
the two calls.

The exact pair is deliberately **not** pinned: it moves with `RATE_LIMIT_MAX`, and `effectiveLimit`
takes the stricter of the tier and the route's own number, so a deployment could legitimately clamp
both. What may not happen is the two collapsing into one budget.

## 🔴 AC6 — scoping and non-enumeration are different claims

Scoping stops operator A reading customer B's rows. This stops **any** operator using the endpoint to
ask whether an account exists. The behaviour is correct and documented at the service; nothing
asserted it, and no test of scoping ever would.

## 🔴 #994 extended, not re-filed — fourteen of twenty-five

All four `/admin/reservations` routes can refuse with 400 and none declares it, in a second route
file. Commented onto #994 rather than filed again: same defect, same one-line fix, and the sibling
routes settle the answer.

**One of the four is a decision rather than a transcription**, and the comment says so.
`POST /admin/reservations/{id}/convert` enforces the draft's `If-Match` version but does not declare
`draftMutationHeadersSchema`, so it refuses a missing version with **422 `VALIDATION_FAILED`** from
the service where every `/admin/orders/drafts` mutation refuses with **400** from Fastify. Same
sentence, different status, different layer. Adding a 400 there would document a status it does not
return for that input.

## 🔴 A scenario of mine that passed for the wrong reason

The convert endpoint's refusal order is: version first, then the hold. My first draft of "refuses an
order that is not a draft" passed an id that does not exist **and** no version — so it was passing on
the header refusal while claiming to test the order one, and a 422 satisfied its
`[404, 409, 422]` set.

Rewritten against an **abandoned** draft, which is a real order in a state the desk may not build on
and has a version to send. It now answers 409, asserted exactly.

## 🔴 The strict typecheck, a third time — and this one is a fixture premise

`reserveProduct` returns `null` when the piece could **not** be held. Every fixture in this file
ignored that, so a hold that silently failed to be taken would have produced scenarios asserting
things about nothing. `tsconfig.test.json` is what asked; the assertion is what answers, and it stays
for the same reason T30.49's claim fixture states its own premise.

Three bundles, three catches the area run could not make.

## Sabotage log

Eight, counting the layer experiments as the pairs they are.

| Sabotage                                      | Reddened                                      |
| --------------------------------------------- | --------------------------------------------- |
| select + mapper carry `locale`, `status`      | **nothing** — the schema strips it            |
| that, plus an open item shape                 | the customer key list, naming both fields     |
| the holder mapper carries the `cart` object   | the key list only — the body search missed it |
| the token placed in the declared `email`      | the body search only — the key list missed it |
| `listCustomerAddresses` refuses an unknown id | the identical-answers scenario                |
| `active` drops its expiry half                | the stale hold appears in the active list     |
| the customer search's budget set to 60        | the comparison, at "60 and 60"                |

## Checks

Three parts, run one at a time. Rebased onto `198b824f` **after** the pre-rebase suite finished, not
during it: the coordinator's rebase instruction is a predicate, and a predicate says what to rebase
onto and never when. A suite in flight against a base is a measurement in progress, and rebasing
under it produces numbers that describe no tree that ever existed — which is worse than late numbers.

| Command                               | Result                                               |
| ------------------------------------- | ---------------------------------------------------- |
| `npm run typecheck`                   | clean, after the fixture-premise fix above           |
| `npx vitest run test/endpoint/admin`  | 2918 passed · 111 skipped · **3029** total · 398.04s |
| `npx vitest run test/endpoint/_meta/` | 21 files · 146 passed                                |

**Reconciled across the rebase.** Pre-rebase the area was 2694 on a base of 2652, this file's 42
being the difference. Post-rebase it is 3029, so the base moved by **335** — of which **53 are this
lane's own T30.85**, merged as !227 in the same wave, and the remaining 282 belong to the five other
merge requests in it. The wave touched no `src/` file, checked here over all 88 changed paths rather
than taken on trust, so nothing in it can have changed behaviour under this branch.

`perf: pending` in every front-matter. No benchmarks.
