## Summary

T33.5a — decide explicitly which tables an organisation owns, and remove the last place where a
uniqueness constraint reached across tenants.

> **⚠️ This also un-reds `main`.** See "The build break" below — merge this before anything else.

## Scope

Four commits. Closes #145.

The issue body lists two sub-tasks and three ACs; the **breakdown** carries a third sub-task and a
fourth AC that the issue never got — the `entry_field_claims` re-key. Both halves are here.

## Part 1 — every table classified

All 103 models in `schema.prisma` are classified in `src/services/authz/scoped-tables.ts`, and every
instance-wide one carries the reason it is instance-wide. A table with no organisation column is a
decision; a decision nobody wrote down is indistinguishable from an oversight.

**A third distinction the ACs did not ask for.** Two groups as specified — but inside the scoped one,
a row either owns an `organization_id` or inherits one through a parent it already points at. Giving
`cart_lines` its own column would be a second source of truth that can disagree with its cart, and a
query filtering on the wrong one would be wrong in a way no test would notice.

So `modelsNeedingColumn()` is **31 of the 57 scoped models**, and that — not the whole scoped list —
is what T33.5b migrates. Two tests keep the chains coherent: a `via` parent must itself be scoped,
and every chain must terminate at a model that owns a column.

**Four arguments decided the harder half.**

|                                                           |                                                                                                                                                    |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A person is not a tenant's record                         | `User` and everything keyed to it stays global — T33.4a put people and companies in separate tables precisely so neither is the other's identity   |
| The model is global, the content is scoped                | `ContentType` vs `Entry`; `OrderState` vs `Order`; `ShippingCarrier` (integration credentials) vs the zones and rates built on it                  |
| The vocabulary that defines scoping cannot be scoped      | per-tenant roles would fork the vocabulary and make `assertOutranks` incomparable across organisations — the comparison T33.1d's guards rest on    |
| Reference data is global because scoping it fails QUIETLY | a scoped tax rate does not throw; it lets two organisations disagree about the same statutory rate, and nobody finds out until an invoice is wrong |

## Part 2 — a reference code is unique within an organisation

#533 keyed `entry_field_claims` on `(field_key, value)`. Globally unique is right for one
organisation: a product's translations share one reference code while two products cannot. On a
multi-tenant instance it means organisation A claiming `SKU-1` permanently blocks organisation B —
and `claimSharedValues()` refuses with a 409 that **names the field and the value**, so the
constraint discloses that some other tenant holds that code.

A uniqueness constraint had become a side channel. The key is now
`(organization_id, field_key, value)`, backfilled to root, with the conflict raised only within the
acting organisation.

The organisation comes from the **acting context at write time** (T33.4b), not from the entry —
entries take their own column in T33.5b, and until then the two coincide because every request acts
as root. The controller reads it off the verified admin, never the request body, the same rule the
author id already follows.

`releaseStaleClaims` is scoped by organisation as well as by translation group: releasing by group
alone would let a write in one organisation free a claim held in another. Asserted directly.

The migration adds the column `DEFAULT 'org_root'` to backfill, then **drops the default** — a claim
must say which organisation took it rather than inherit one nobody chose.

## The build break

`!75` put `test/` into the typecheck gate and `!76` added a test file. Each pipeline was green and
**neither ran against the other**: an MR pipeline builds the source branch, so `!76`'s never had
`test/` in the gate and `!75`'s never saw the file. Merging both left `main` failing
`npm run typecheck`.

The error is mine. The token audit guarded
`typeof challenge === "string" ? challenge : challenge.challengeToken` around
`mintTwoFactorChallenge`, which returns `string` — so the else branch narrowed to `never`. Written
against a union the function does not have, and invisible until the file was compiled for the first
time.

Worth carrying forward: **two green pipelines do not imply a green merge when one of them changes
what the gate checks.**

## Four documentation rows that never landed

`docs/authorization.md` ends in a table of where each rule lives. Rows for the organisation-scope
meta-test (T33.4c), the invitation binder (T33.4c), the token audit (T33.4d) and the scoped-table
list (T33.5a) were each written, and none of them landed — prettier re-flows that table's column
widths on every edit, so every `replace()` matched nothing and silently returned the string
unchanged. A no-op three times over.

All four are in now, and the edit asserts the rows are present afterwards rather than trusting the
replace.

## Verification

| Regression                                               | Fails                                              |
| -------------------------------------------------------- | -------------------------------------------------- |
| A `VendorPayout` model added to the schema, unclassified | 2 assertions, naming it                            |
| `TaxRate` flipped to organisation-scoped                 | the reference-data rule, with the invoice argument |
| `CartLine`'s `via` pointed at `Setting`                  | the coherence check, drawing the arrow             |
| Every claim taken as root — the old global namespace     | 3 of the 4 new claim tests, including AC4          |

The reason-length rule caught nine of my own entries that were too terse to be reasons — the check
working on the file it guards.

Six of the seven #533 tests are untouched. Two assertions elsewhere reach into the table by its
primary key (`reservation-repo.test.ts`, one line of `shared-fields.test.ts`); those assert on the
table's SHAPE rather than on the rule and now read by the new key. Every behavioural assertion is
unchanged. (The breakdown says eight #533 tests; the file has seven.)

`378 files / 2942 tests green at TEST_WORKERS=4.` Typecheck — now including `test/` — lint, prettier,
endpoint inventory and the input-bounds ratchet all clean.

## ⚠️ Before T33.5b: seven judgement calls to confirm

Recorded in the milestone doc with the argument both ways. Each is classified with a defensible
reason, but the reason is a reading of intent rather than something the code forces — and T33.5b
makes them expensive to reverse, because changing one after the columns exist is a data migration
rather than a line edit.

`Wallet` (+ deposits/holds/ledger), `CustomerGroup`/`UserCustomerGroup`, `PriceList`, `Menu`/`MenuItem`
and `NewsletterSubscriber` are classified **scoped**; `AuditLog` and `SavedView` **global**.
