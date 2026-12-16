# T30.47 — Customer groups & price lists

Closes #616

Ten endpoints: four on the segments, two on a customer's membership, four on the price lists.
Scenario documents under `docs/endpoints/scenarios/admin-commerce/`, tests in
`test/endpoint/admin/customer-groups.test.ts`.

## What already exists, and is deliberately not rewritten

`test/integration/customer-groups.test.ts` is a thorough subject-matter file, and it already covers
**three of the four acceptance criteria**:

- **AC1** — membership changes the price the catalog returns: "assigns and removes a membership, and
  the price follows", asserted through the public product read (`price.source` moves between `base`
  and `price_list`).
- **AC2** — conflicting lists resolve by documented precedence: "AC3 — the higher priority wins" and
  "equal priority resolves deterministically (newest first)".
- **AC3** — a group in use is not deleted: "refuses to delete a group that still has members" and
  "refuses to delete the default group".

Two tests of one rule disagree the day the rule changes, so none of that is repeated. What this file
adds is the endpoint contract around them — the status classes, the bounds, the round-trips — plus
the one criterion nothing reaches and the capability split asserted rather than assumed.

## 🔴 AC4 asks for a check that does not exist, and the criterion looks wrong rather than the code

> A price list entry in a currency with no exchange rate is rejected at write time.

It is not rejected. `createPriceListForAdmin` calls `getCurrency`, which resolves against the
**active** currency set and 404s an unknown code. `ExchangeRate` is a separate model and nothing in
the price-list write path reads it. Measured: a currency created with zero rates in either direction
takes a price list with a **201**.

The existing coverage that looks like this criterion is not. "ignores a list for another currency"
is the **resolver** declining to apply a list whose currency is not the one being priced — a
different claim, at a different layer, and true of a list that was accepted at write time.

And that resolver behaviour is why the criterion's premise looks wrong rather than the code's. **A
price list only ever applies to a cart already in its own currency** — `price-resolver.ts:135` and
`:219` pick a price-list row on an exact currency match — so no conversion happens and no rate is
needed.

**The one place the argument could have broken is the conversion path, so it was checked rather than
assumed.** An entry with no base price authored falls back at `:232`, and a price-list row CAN be
converted there — but it is picked in `ctx.baseCurrency.code`, never in an arbitrary currency. The
only price-list row ever converted is a base-currency one, and the base currency's rates are an
instance-wide concern rather than a property of the list being written.

That path is safe with no rate anyway. `convertOrKeep` at `:281` is
`if (sameCurrency || !ctx.rate) return { …, currency: ctx.baseCurrency, source: "base" }` — it
returns the amount **in the base currency and says so**, rather than converting at 1:1 and lying
about the denomination. A missing rate degrades by telling the truth.

So requiring a rate at write time would refuse a list that works, and would refuse it on a property
that is not the list's to satisfy.

Reported as an acceptance-criterion discrepancy, not filed as a defect — the shape from T30.14,
where an AC asked for something that was never built and the right move was to amend the AC and
assert what the code does. The scenario records the 201 with a message that says what a change would
mean:

```ts
expect(
  res.statusCode,
  "if this becomes 422, the write has grown the exchange-rate check AC4 describes",
).toBe(201);
```

Its companion is what stops that reading as "the write validates nothing": a **deactivated**
currency IS refused with a 404. The write has a currency gate. It is not the gate AC4 names, and
sabotaging `listCurrencies(true)` to `false` reddens it.

**This needs a decision**: amend AC4 to the gate that exists, or state the case for the one it
describes. I have not changed product behaviour either way.

## 🔴 The capability split here is the one that is right — and it is asserted in both directions

`customer-groups.routes.ts` opens by saying what it does, and unlike the customer tax surface (#964,
filed from #614) it then does it:

> Split by capability on purpose: the segments and their price lists are shop configuration
> (`settings:manage`), while putting a _person_ into a segment is a customer-record change
> (`users:manage`) — the same split the rest of the admin uses, so neither role can quietly do the
> other's job.

Eight routes are `customer_groups.edit`; the two membership routes are `users.edit`. That split is
the only thing stopping a segment editor from moving customers between price tiers, and it lives in
two `requirePermission` calls a tidy-up could merge.

A test that only asserted "`users:manage` cannot edit a group" would leave it half-proved — an
implementation guarding everything with `customer_groups.edit` satisfies it. So the mirror is
asserted too: **`settings:manage` cannot read or write a person's segments.** Collapsing the second
guard reddens both and nothing else.

Worth recording as the positive case beside #964: three comments there claimed a boundary the code
did not enforce; one comment here claims a boundary the code does enforce. The difference is visible
only to a test that asserts both directions.

## A read behind a write permission

All ten routes name `.edit`, including the four GETs. `settings:manage` carries `customer_groups`
with MANAGE, so no actor holds view without edit and the distinction is inert — #956's shape again.
The scenarios assert the refusal that exists, not the one the permission's name implies.

## Two deletes on one screen, and only one cascades

Deleting a **group** in use is a 409 naming its members and price lists. Deleting a **price list** in
use succeeds and takes its `EntryPrice` rows with it, leaving the catalog on the base price. Both are
right and they sit next to each other in the same admin screen, which makes them the pair an
operator will get wrong. Pinned in both documents.

## 🔴 On AC3, the half a status check cannot see

The refusal is covered next door. What is asserted here is what is true **afterwards**: the group
survives and **so does the membership**. A guard that refused after deleting the memberships would
satisfy the status assertion and violate the criterion exactly as written — "never leaves a customer
pointing at a missing group".

## Sabotage log

| Sabotage                                                     | Reddened                                          |
| ------------------------------------------------------------ | ------------------------------------------------- |
| the membership guard → `customer_groups.edit`                | both `settings:manage` refusals, and nothing else |
| `listCurrencies(true)` → `(false)`                           | the inactive-currency 404                         |
| the in-use delete guard → `if (false)`                       | AC3's refusal-and-aftermath scenario              |
| the one-default demotion's `where` narrowed to match nothing | the default **count** scenario                    |

The last one is the one worth naming. The scenario counts the defaults rather than asserting the new
group is one, because asserting the new group's flag passes against an implementation that set a
second flag and demoted nobody — which is the failure the invariant exists to prevent.

## Checks

```
npm run typecheck                    4 tsconfigs · clean
npx vitest run test/endpoint/admin   516 files · 2189 tests · 2107 passed · 82 skipped · 0 failed
npx vitest run test/endpoint/_meta    43 files ·  146 tests ·  146 passed ·  0 skipped · 0 failed
```

Read from each run's JSON rather than the summary line, because the default reporter names only
failing files — a file that never matched the glob gives a green summary indistinguishable from a
correct one:

```
endpoint/admin/customer-groups.test.ts -> passed, 58 scenarios
```

Run one command at a time. Two vitest runs in one worktree share `<db>_w1..wN` — the names are per
WORKER, not per RUN — so a second run truncates the first one's tables and scatters
`PrismaClientKnownRequestError`s across files the branch never touched. That cost three misleading
results on the previous bundle before the mechanism was clear.
