# T30.18 — Address book

Endpoint QA for the five endpoints of issue #587. An address here is the input to shipping-zone
resolution and to tax place-of-supply, so almost every assertion is written against the **rows**
rather than the responses.

`docs/endpoints/scenarios/profile/{GET,POST}_me_addresses.md` ·
`{PATCH,DELETE}_me_addresses_id.md` · `POST_me_addresses_id_default.md` ·
`test/endpoint/account/addresses.test.ts` — 38 scenarios.

The flow-level coverage is `test/integration/address.test.ts` and is referenced from the documents
rather than repeated. There was no endpoint-level file for this surface at all: the bundle's
"Current state" counted four endpoints as reached by a test under `test/endpoint/`, and the file
reaching them is `auth/impersonation-denylist.test.ts`, which names the routes to prove an
impersonated session cannot call them and exercises none of their behaviour.

## AC 1 — exactly one default

Asserted as a **count over the rows**, never as a flag on the response: the failure this shape has
is two rows both claiming the default, and the response returns the one that was just promoted, so
it looks correct in the broken case too. The dedicated endpoint's scenario uses **three** addresses,
not two — with two, a handler that swapped the flag rather than clearing all of them would pass.

All three doors to the invariant are covered: the create with `isDefault`, the patch with
`isDefault`, and the dedicated endpoint. Two doors to one invariant is two chances to break it.

## AC 2 — byte-identical

The criterion says the failing call leaves the other person's row **byte-identical**, and that word
is doing work: a test that stops at the 404 proves only the first half. Each ownership scenario
reads the whole row before and after and compares with `toEqual`, `updatedAt` included — which is
what separates "refused before anything was attempted" from "written and then corrected".

The promote scenario adds a second assertion: after A is refused B's id, **A's own book still has
exactly one default.** A handler that cleared the caller's defaults before discovering the target
was not theirs would leave A with none, and A would only find out at checkout.

## AC 3 — the order keeps its address, and that is why it needs a test

It holds by construction: `Order.shipTo` is a `Json?` snapshot and there is no foreign key from an
order to an address, so the delete cannot reach it. An invariant that holds because of an absent
relation is the kind that disappears silently — normalising `shipTo` into a relation is a
reasonable-looking refactor that would blank out every order whose address was later deleted, and
no test in the delete path would notice, because there is no delete-path code to break.

The scenario reads the order back **through the customer's own endpoint** as well as from the row.
Reading only the row would pass for a mapper that had started joining the address table.

## 🔴 AC 4 describes validation that does not exist — filed as #879

The criterion asks for _"EU country/postcode validation … with `details.fields`"_. The country half
is real: `assertCountry` reads the ISO reference table, so a shape-valid code no zone could match is
a 400. **The postcode half does not exist anywhere on this path** — `zip` is
`minLength: 1, maxLength: 20` and nothing compares it to the country.

On its own that is a UX gap. It is filed because of what sits downstream:

- `src/services/shipping/zone-match.ts` matches a zone's postcode patterns with **no** country
  test, and a postcode match outranks a division, a region, a country and the union. A zone written
  as `{ countryCodes: ["FR"], postcodePatterns: ["75***"] }` therefore also matches an Italian
  destination whose zip is `75100` — Matera — and beats the correct Italy zone.
- `src/services/commerce/tax/zone-resolver.ts` does the opposite, and says so:
  _"A zone that names countries only applies inside them, whatever else matches."_

Two implementations of "which zone is this address in", in one product, disagreeing about whether a
postcode is scoped by country — and no validation stopping a customer typing the input that
separates them. Tax is unaffected; shipping rate selection is not. Both files are outside lane L3,
so #879 is filed rather than fixed, and S8 pins the current address behaviour with the issue
referenced so that building the validation turns it red.

## The seven sabotages

Each anchor was asserted present **and unique** before being written, and restored with
`git checkout -- <path>`; `git status --porcelain src/` was empty after every one.

| #   | What was broken                                                         | What went red                                     |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------- |
| 1   | creating a default no longer clears the previous one                    | AC 1 on the create                                |
| 2   | the list's `userId` scope is dropped from the `where`                   | the two-actor list scenario, rows **and** total   |
| 3   | `findAddressForUser` drops the `userId`                                 | all three AC 2 scenarios — patch, promote, delete |
| 4   | deleting the default no longer promotes another                         | the book-with-no-default scenario                 |
| 5   | the country is no longer checked against the reference table            | the create's and the edit's country scenarios     |
| 6   | the DTO and the schema both grow `userId` and `createdAt`               | the exact key set, on the list and on the create  |
| 7   | the delete clears matching orders' `shipTo` — a relation with `SetNull` | AC 3, in the row and through `/me/orders`         |

Number 6 needed **both** layers, exactly as on `/me/profile` in T30.17: the response schema names
its properties, so a mapper growing a field alone changes nothing on the wire.

## Counts

```
npm run typecheck                     4 tsconfigs, clean
npx vitest run test/endpoint/account  8 files, 169 passed
npx vitest run test/endpoint/_meta/  21 files, 146 passed
```

Five scenario documents, 38 scenarios, all five endpoints ☑ scen · ☑ tests · ☑ green, and all four
write endpoints ☑ round-trip. `npm run gen:inventory` was run to verify the front-matter parses and
its three generated artifacts were reverted — the coordinator regenerates them after the merge.

No `perf` block on any of the five: all are benchable after merge.
