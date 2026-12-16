# M48 — Memberships & Gated Content

Branch `milestone-m48-c4f56c`. Epic #116. Breakdown
`docs/milestones/M48-memberships-gated-content.md`.

Plans as data, subscriptions with a lifecycle, and **one** entitlement mechanism every read path
checks — plus, since D48.4, automatic card renewal behind the payment provider interface.

## Commits

Twenty-three, rebased onto `be0434d7` (main with M44 and M42's export half merged). One per sub-task, plus the fixes and
test corrections each named below.

| Task   | What                                                     |
| ------ | -------------------------------------------------------- |
| T48.1a | Plans, the three volume models, the entitlement registry |
| T48.1b | Subscription lifecycle, one active per plan category     |
| T48.1c | Purchase through the existing order pipeline             |
| T48.4a | The stored mandate, behind the provider contract         |
| T48.2a | The entitlement resolution service and its cache         |
| T48.3a | The append-only usage ledger and the quota service       |
| T48.3b | The scheduled lifecycle sweep                            |
| T48.4b | The recurring charge run, with dunning                   |
| T48.1d | Operator grant, revoke, CustomerGroup provenance         |
| T48.2b | Gates on every read path                                 |
| T48.2c | The teaser allow-list and the audience-keyed page cache  |
| T48.3c | Grace, renewal notices and the expiry reminder           |
| T48.4c | The customer's control of their own mandate              |
| —      | The cross-organisation entitlement leak, closed          |
| —      | The three regressions the full suite found               |

## Decisions the coordinator gave me

- **D48.5 — a purchased membership is a `Subscription`, NOT an M33 `Membership` row.** Activation
  writes no membership row. Five services read that table as "who may act inside this company"
  (member list, member count, the invitation's already-a-member check, the grant sweep, the privacy
  export), and a row per paying customer would redefine what a member is. Enforced by a test, not
  documented.
- **Keep the `qc_m48` / `qc_m48_test` / `qc-m48-redis` resource names** rather than switching to
  `qc_wt3`. Teardown this round is manual regardless — `scripts/worktree/remove.sh` looks for
  `../qc-wt<n>` and all three worktrees are under a different directory. I drop them at the end.
- **T48.4a comes straight off T48.1c**, not off the whole T48.2/T48.3 tree, so the mandate work does
  not get the tail end of attention. Done: T48.4a is committed.
- **Bundle ids 103–109 are recorded, not renumbered.** 103/104 are M47's unused tail (round-2 debt
  never written down); 105–109 were never assigned to anyone.

## Shared files and registries touched

### Bundle map — final state on the merged tree

**T30.120** (admin membership plans, 9 endpoints) and **T30.121** (the customer's own membership and
the cards that renew it, 6). Both phase 3, both inside the 5–10 floor and cap. The merged map is
**95 bundles over 615 endpoints**.

`test/unit/endpoint-bundles.test.ts`:

- **RESERVED_BY_ANOTHER_LANE** — I removed my own 120–124. 120 and 121 now EXIST, so reserving them
  was the stale lie the self-cleaning assertion refuses, and 122–124 moved to SKIPPED where they
  belong. **M42's 111–114 are left standing** for its import half; its 110 is already gone from the
  map because T30.110 landed with the export half.
- **SKIPPED_BY_BLOCK_ALLOCATION** — my **122, 123, 124**, written last once the real count was
  known. Main's 103–109 untouched.

### Pinned counts — re-derived by EXECUTING on the merged tree

| Where                  | Value                                | Whose                                                                                                                                                                                                                                                  |
| ---------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| notification registry  | **98** (was 84)                      | **Mine.** Fourteen membership events. M42's export half raises none, so it survived the merge unchanged — confirmed by executing, not assumed.                                                                                                         |
| tracked-model list     | **8** (was 7)                        | **Mine.** `subscription`.                                                                                                                                                                                                                              |
| `system-roles.test.ts` | developer **28**, super_admin **26** | **M42's**, not mine — `personal_data:export`. Before this rebase I executed it and got 27/25, which was right then. M48 adds no capability to `CAPABILITIES`; its two permission resources live in `authz/catalog.ts`, which those counts do not read. |

Every one read with `npx tsx -e` over the compiled module on the merged tree, never by adding a
delta to a literal. All three already agreed with what the tests pin, so nothing needed adjusting —
which is the outcome executing is supposed to produce, and the reason not to skip it.

### 🔒 The cross-organisation entitlement leak (closed)

`resolveEntitlements` summed a person's subscriptions across EVERY organisation, so a membership
bought from organisation B unlocked organisation A's members-only content. It looks entirely
ordinary from outside — one customer, one active subscription, access granted; no error, no empty
result.

The shape is an **instance-scoped parent with an organisation-scoped child, aggregated**: `User`
belongs to the instance, `Subscription` belongs to an organisation through its plan. "An account
belongs to the instance" is true, and it is exactly the sentence that stops you thinking about
organisations right before you aggregate something that is not the instance's. M42 hit the same
shape with `User` → `Order`; M39 hit it in `order-desk-lookup.service.ts`.

Fixed by `EntitlementQuery.organizationId`. **Every gate must pass it**; it is optional only because
the account surface legitimately shows a person everything they hold. The narrowing is applied to
the cached ROWS, so one cache entry per person serves every organisation. Verified by removing the
narrowing and watching the test fail.

### Registries answered

| File                                              | Entries                                                                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `authz/scoped-tables.ts`                          | `MembershipPlan`, `MembershipPlanCategory` (org-scoped); `Subscription` (scoped via `MembershipPlan`); `PaymentMandate` (global — a credential belongs to the person) |
| `privacy/personal-data.ts`                        | plans/categories `none`; `Subscription` personal/full/**retain** (fiscal, on `Order`'s ruling); `PaymentMandate` personal/summary/delete                              |
| `retention/policy.ts`                             | all four `retained` — the subscription inherits M40's fiscal retention because it is the evidence behind an invoice                                                   |
| `content/duplicate/model-copy.ts`                 | `MembershipPlan: skip` — duplicating a product must not clone the plan that prices it, or the copy is a live offer nobody wrote                                       |
| `history/registry.ts` + `constants.ts`            | `Subscription` tracked; `grantReason` and `userId` excluded by name                                                                                                   |
| `authz/catalog.ts`                                | `membership_plans` and `subscriptions` — two resources, on M33's organizations/memberships precedent                                                                  |
| `audit.service.ts`                                | 2 target types, 5 actions                                                                                                                                             |
| `privacy/export-sections.ts` + `export-bundle.ts` | `Subscription` → its own `memberships` section                                                                                                                        |
| `i18n/messages/{en,fa}/membership.ts`             | new domain file, both locales                                                                                                                                         |

## Guards verified by BREAKING them

Every one of these was seen to fail with the break in place, then restored and seen green.

| Guard                                              | The break                               | What failed     |
| -------------------------------------------------- | --------------------------------------- | --------------- |
| Entitlement-key validation (T48.1a AC3)            | `unknownEntitlementKeys` → `[]`         | 2 tests         |
| Volume-model validation (T48.1a AC1)               | `validateVolumeModel`'s throw disabled  | 5 tests         |
| One-active-per-category partial index (T48.1b AC1) | `DROP INDEX` on the test shards         | both AC1 tests  |
| Activation idempotency (T48.1c AC2)                | replay check → `null`                   | the replay test |
| **D48.5 no-`Membership`-row**                      | added the forbidden `membership.upsert` | see below       |
| Mandate: no card columns (T48.4a AC2)              | `ALTER TABLE ADD COLUMN card_number`    | the column test |
| Mandate: revoke at the gateway (AC7)               | gateway call skipped                    | the revoke test |
| Mandate: hard decline terminal (AC5)               | branch disabled                         | 2 tests         |

### ⚠️ The D48.5 test was VACUOUS on its first writing

Written as a global `prisma.membership.count()` before/after. With the forbidden write added back,
**it stayed green.** Cause: **`users_enrol_in_root_organization`**, an `AFTER INSERT ON users`
trigger that creates a root-organisation membership for every account. The row already existed, my
`upsert` matched it, and a count cannot see a write that changes nothing.

Rewritten to create a **non-root selling organisation** and assert three things: the buyer's set of
membership organisations is unchanged; the buyer is absent from the seller's member list
specifically; and no membership gained a `roleId`. That version fails under the same break.

### ⚠️ A SECOND vacuous test, same class as the D48.5 one

The T48.3b idempotency test first raced two whole SWEEPS. It stayed green with the conditional
update removed. Cause: the two sweeps' `findMany` reads **serialise on the connection pool**, so the
second sweep simply found nothing — the assertion passed whether the update was conditional or not.

Fixed by extracting `enterGrace` / `expireSubscription` and racing the conditional update DIRECTLY,
with both callers handed the same id so both have "read" by construction. That version fails under
the same break.

**Rule:** racing two whole OPERATIONS does not race their internals. If the property under test is
an interleaving inside a function, the test must force that interleaving — by racing the smallest
unit that carries the property, or with a barrier that observes the database.

### 🔴 T48.4b — two real money bugs the tests found, and one honest non-result

**Bug 1, AC1.** The attempt NUMBER was computed from an unlocked count. Two workers read 0 and 1,
claimed attempts 1 and 2 for the same period, and BOTH charged the card — the second wearing the
costume of a retry. The unique key `(subscription, period, attemptNumber)` was never violated,
because the two workers were no longer asking for the same row. #573's shape exactly. Fixed by
moving the whole decision — count, retry-due test, insert — inside the subscription's row lock.

**Bug 2, AC2.** "Is this due" lived only in the sweep's QUERY. A redelivered job carries a
subscription id, not a decision, so replaying yesterday's renewal job found the customer's NEW
period, with no attempts to collide with, and charged them a month early. The unique key cannot
help: the two attempts are genuinely for different periods. The due test now lives in the function
that charges.

Both are asserted by counting what reached the GATEWAY, never what reached the database. A row count
would pass for an implementation that charged twice and recorded once — precisely #573's failure.

**The non-result, recorded because it is easy to misread later.** Removing `FOR UPDATE` fails NO
test. That is a fact about Postgres, not a gap: the claim inserts a row whose FK points at
`subscriptions`, and an FK insert takes `FOR KEY SHARE` on the parent, which already conflicts with
an exclusive holder's `FOR UPDATE`. The claim waits either way. **The explicit lock is defence in
depth, not the guarantee** — the unique key and the two guards above are. Written into the test's
own comment so nobody removes the load-bearing guard on the strength of a green suite.

**A second trap, met twice:** `git checkout -- <file>` restores a file to its COMMITTED state, so
using it to undo a sabotage also throws away any uncommitted work in that file. It silently reverted
an in-progress change once here and an untracked file could not be restored at all earlier. **Commit
before sabotaging.**

**Rule this leaves:** assert over the specific rows the thing under test would touch, in a context
where it is the only possible writer. A global count is the wrong instrument whenever anything else
writes the table — and here the other writer was a trigger, invisible in the application source.

The four triggers in this database: `users_enrol_in_root_organization` (writes a row — the only one
that can make an "asserts nothing was created" test vacuous), `entries_search_vector_trg`,
`terms_search_vector_trg`, `organizations_forbid_root_delete` (refuses a delete).

## Migrations

All contain **only** their own statements — verified against #571's drift (`entry_prices` DROP
INDEX, `profile_field_definitions` DROP DEFAULT ×3, the `stock_waitlist_entries` rename), and a
fresh probe database built from the migrations alone returns "This is an empty migration".

- `20260901100000_m48_membership_plans` — before the coordinator's `20260901120000` reconciliation,
  which is fine: my tables are new and independent of its three.
- `20260901130000_m48_subscriptions` — the partial unique index is the constraint.
- `20260901140000_m48_payment_mandates`
- `20260901150000_m48_usage_ledger`

⚠️ `prisma migrate diff --from-config-datasource` diffs against the LIVE database, so drift already
applied there is invisible. The real check is a probe database built from the migrations alone.

## Acceptance criteria

**Every AC of all fourteen sub-tasks is met.** T48.0a was the owner gate, answered as D48.4 before
dispatch and closed as #506.

| Task   | ACs   | Notes                                                                 |
| ------ | ----- | --------------------------------------------------------------------- |
| T48.1a | 7/7   | AC1 asserted per mode, with the columns each mode FORBIDS             |
| T48.1b | 6/6   | AC1 under genuine concurrency, index verified by dropping it          |
| T48.1c | 6/6   | AC1 field-by-field against an equivalent service order                |
| T48.1d | 6/6   | AC3 (the subtle one) sabotage-verified                                |
| T48.2a | 6/6   | AC4 asserted by query COUNT, never by timing                          |
| T48.2b | 11/11 | AC6's coverage test verified by making a path stop composing the gate |
| T48.2c | 9/9   | AC4 is the cache-key disclosure; threshold asserted on both sides     |
| T48.3a | 6/6   | AC2 under genuine concurrency; row lock verified by removing it       |
| T48.3b | 5/5   | AC1 raced at the unit that carries the property                       |
| T48.3c | 7/7   | Both explicit NON-events asserted, not merely documented              |
| T48.4a | 8/8   | AC2 over `information_schema`; no real gateway in any test            |
| T48.4b | 8/8   | Two real money bugs found by the tests — see above                    |
| T48.4c | 6/6   | AC5 enumerated per endpoint                                           |

### Nothing was deliberately left out

The only scope decision worth naming: the **preview path is not entitlement-gated**, stated at
length in `content-read.service.ts`. It is token-guarded, per-entry, revocable, and already shows
unpublished content — a wider grant made deliberately, not a gate forgotten.

## Notes for the reviewer

- A membership has **no price column**. It points at a `SERVICE` catalogue entry and the existing
  price machinery prices it. A test asserts over `membership_plans`' columns that no price, currency
  or discount column exists, and another asserts the membership services' source never mentions a
  gateway, a rate or a coupon.
- **Grace is not a sixth status.** It is `ACTIVE` past `endsAt` and inside `graceEndsAt`, derived in
  one place. The status set is asserted closed against the database's own enum.
- A **guest cannot buy a membership** — refused at checkout before the cart is priced, because there
  is no account to entitle and noticing at settlement means money taken for access never granted.
