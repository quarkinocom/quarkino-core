## Summary

Nine defects from the round-10 triage, each with its own commit and its own closing
reference. Four of them are the same shape wearing different clothes: a rule the code
believes it enforces, enforced nowhere — a per-organisation setting overlay that stops at
a directory boundary, a coupon country gate that has never once been evaluated, a
retention registry covering five of twenty-seven tables, and a coverage guard that
accepted "resolved the reader's entitlements" as proof a read path applies them.

The other five are ownership and lifecycle: an asset deduplicated across tenants, a
storefront address that needed a redeploy to change, an abandoned payment that left an
order nobody could pay, a subscription recovery that erased its own evidence, and a
shared saved view that died with whoever happened to create it.

Two migrations, both reversible. No behaviour is removed; three tests that pinned
behaviour this branch deliberately changed are inverted with the reason in place.

## Scope

Nine issues, nine commits, one closing reference each — the `#699` discipline, because a
merge drops the tail of a long `Closes` list and the description's reach is four.

| Commit     | Issue | What it closes                                                   |
| ---------- | ----- | ---------------------------------------------------------------- |
| `a290dafd` | #755  | Asset written into root; per-policy dedupe leaked across tenants |
| `a9df848b` | #712  | Storefront address was an env var, so it needed a redeploy       |
| `c162f9d8` | #734  | Abandoned redirect payment left the order unpayable              |
| `ee1d1ffa` | #746  | Country-restricted coupon redeemable from anywhere               |
| `876076b4` | #745  | Grace recovery left no trace on the row                          |
| `31df420f` | #735  | 22 of 27 purgeable models had no purge job                       |
| `fb08ee00` | #689  | Shared SavedView died with its creator                           |
| `787fcaf3` | #731  | 30 modules read settings past the override overlay               |
| `fe4dc64e` | #741  | Coverage guard accepted resolving as applying                    |

Two further commits carry no closing reference, deliberately — their issues are closed by
the commits above:

- `a8c316eb` — the fourth #734 door, at Stripe (below).
- `b6ebeea5` — two defects the gate found in this branch, belonging to #731 and #735.
  They ride in a follow-up rather than an amend because the working tree held uncommitted
  notes, and a rebase over those has cost this repo a task before.

## Key changes

### Tenancy

**#755 — an asset belongs to one organisation.** `Asset`'s dedupe key was
`(checksum, uploadPolicyId)`, so two organisations uploading byte-identical files shared
one row, and the second uploader received the first's asset. The key is now
`(checksum, uploadPolicyId, organizationId)` and `organizationId` is a _required_ input on
`CreateAssetInput` and `UploadInput` — required rather than defaulted, because every org
column in this schema carries `@default("org_root")` and an omission would silently write
root exactly as the old constant did. The type found five upload doors, not the four that
were obvious: media admin, case documents, UGC attachments, form submissions, and
`upload-grant.service.ts`.

**#731 — the setting overlay reached only its own directory.** A per-organisation override
is honoured by the resolver alone; thirty modules still read the raw row, seven of them
through `prisma.setting` directly. Their value was the instance's no matter what an
organisation had configured. All of them now go through `resolveSettingValue` /
`resolveSettingValues`. This was not a rename: the resolvers return _values_ where the
repository returned _rows_, so every call site was rewritten. Four multi-key readers were
batched while open — `site-jsonld.service.ts` went from nine queries to one.

### Payments

**#734 — an abandoned payment releases the order.** `Order.paymentStatus = "FAILED"` plus
`startPaymentForOrder`'s refusal of any order that is not PENDING meant a customer who
reached the bank page and pressed cancel owned an order nobody could pay. It now clears
the attempt and leaves the order payable; `payment_abandoned` and `payment_failed` are
separate events so an operator can tell a lost sale from a broken payment method without
opening the ledger. A decline is released for the same reason — a refused card is a reason
to try another card. The resume branch is now taken only by providers that implement
`resume`, which is Stripe alone; a redirect provider falls through to a fresh attempt with
its own idempotency key.

**`a8c316eb` — the fourth door.** The Stripe webhook still set `FAILED`, and it is the door
most customers walk through. It now releases too, but _keeps_ the intent id: a Stripe
PaymentIntent survives a failed charge and is the thing the customer retries against, so
this is the one provider where resuming is correct.

**#746 — the country gate.** The COUNTRY rule existed, was configurable, and was never
evaluated: the destination country never reached it. It now returns a distinct
`coupon.destination_unknown` refusal when the destination is unknown rather than passing,
and both order-desk call sites pass the country from `order.shipTo`.

### Lifecycle and retention

**#745 — a recovery from grace leaves a trace.** Renewal cleared `graceEndsAt` and recorded
nothing, so "did this subscription recover, or was it never in grace" was unanswerable. The
change is captured through the existing history machinery, before and after.

**#735 — the retention registry, both directions.** Five of twenty-seven purgeable models
had a purge job; seventeen tables had no delete path at all, including OTP tokens, refresh
tokens, trusted devices, IP blocks and every notification delivery record. The guard only
asserted that registered jobs were legitimate, never that purgeable models were registered,
so the gap was invisible by construction. Eighteen jobs added, and the guard now checks
both ways with an empty `DELETED_ELSEWHERE` register that fails on a stale entry.

**#689 — a shared view outlives its author.** `SavedView.ownerId` was a required foreign key
whatever the view's scope said, so erasing an admin deleted the ROLE and ALL views the team
was using. `ownerId` is now nullable with `onDelete: SetNull`, and erasure gained an
`eraseOnly` narrowing: PRIVATE views are erased, shared ones are _detached_. Detaching
matters — a spared row still pointing at a scrubbed tombstone went invisible the moment role
assignments were deleted.

### Configuration

**#712 — the storefront address is configuration.** `PUBLIC_WEB_URL` was read at ~20 call
sites, so changing where the storefront lives meant a redeploy. It is now the
`storefront_url` setting, validated to a bare origin, with the env var as the fallback and
a dev default behind that. It is registered instance-only, under the owner's ruling that
this is one shop whose organisations own content.

### Guards

**#741 — the coverage guard required mentioning, not applying.** Six accepted tokens, shared
by every path, one of which was `resolveEntitlements(` — _what does this person hold_, not
_may they see this_. Requirements are now per path and ANDed, so the list carries how each
surface restricts. The token could not simply be dropped: the sitemap has no reader and
genuinely composes nothing else, and naming `requiredEntitlement(` there is what let it go.
Two ratchets keep the hole shut — `resolveEntitlements(` is illegal as any path's
requirement, and an empty requirement list fails.

## Testing & verification

Green gate, ten commands, Node 24: **818 test files, 8308 passed, 8 skipped, exit 0.**
Five new test files
(`asset-tenancy`, `storefront-url`, `coupon-country-gate`, `saved-view-ownership`,
`sale-rules-instance-only`) plus additions to the payments, membership, retention and
erasure suites.

Every guard in this branch was sabotage-verified: the code was broken and the _right_ test
was watched to fail. #741 was verified in both directions — removing the predicate from the
collection query (the issue's own reproduction, which the old guard passed) and removing the
audience from the page cache key each fail exactly the path that lost it.

The first gate run was red, and both findings were real. Three `Promise.all` batches in
#731 were written with `await` inside the array — a lint error, and the opposite of what
the batch was for. And `retention-dry-run.test.ts` used `WebhookEvent` as its stand-in for
a table nobody purges, which #735 had just given a job: the third test to pin that premise
and the one an earlier sweep missed, because it lives under `test/endpoint/` rather than
`test/integration/`. Both are fixed in `b6ebeea5`.

## Behavior / compatibility

Three tests pinned behaviour this branch deliberately changed and are inverted rather than
deleted, each with the reason above it: the offline rejection, the signed `failed` callback
and the Stripe failure now assert the order is _released_ instead of failed. Two retention
tests that required `WebhookEvent` to stay unpurged are inverted for the same reason.

`retention-dry-run.test.ts` is strengthened rather than inverted: the dry-run's "no job"
branch is now a fail-safe for a purgeable model somebody adds without one, not a state this
instance is in, so the test asserts no row is unclaimed. The distinction it guarded is
untouched — a null count means nothing purges the table, a zero count means the predicate
ran and found nothing due.

Behavioural changes a reader should expect:

- A failed or abandoned payment no longer moves the order to `FAILED`. The attempt's
  `PaymentTransaction` row carries the terminal status; the order stays payable.
- A country-restricted coupon now refuses when the destination is unknown, where it
  previously passed.
- Seventeen tables now have retention jobs and will begin deleting on their policies.
- Erasing an admin no longer removes their shared saved views.

## Migrations & ops

Two, both with a `down.sql`:

- `20260907120000_asset_dedupe_is_per_organisation` — widens Asset's unique key to include
  `organization_id`.
- `20260907140000_saved_view_survives_its_author` — makes `saved_view.owner_id` nullable,
  `ON DELETE SET NULL`.

`storefront_url` is seeded from `PUBLIC_WEB_URL`, so an existing deployment keeps its
current address with nothing to run. The env var remains the fallback and is not removed.

The retention jobs (#735) begin deleting rows on their configured policies from the first
sweep after deploy. That is the intent of the issue, and worth knowing the date of.

## Security 🔒

Three of these are disclosure or availability defects. #755 was a cross-tenant read: one
organisation receiving another's file. #741 was a guard that would have passed a read path
serving gated content to anybody. #735 left credentials-adjacent rows — OTP tokens, refresh
tokens, trusted devices — with no delete path at all, which is a retention obligation as
much as an exposure one. #689 is availability, not disclosure: no data leaked, a team lost
its shared views.

## Reviewer guide

Start with `src/services/settings/setting-overrides.ts` and
`src/services/membership/content-gate.ts` — the two places where a decision is recorded
rather than a mechanism changed. Then `src/services/payments/payment-settlement.service.ts`,
whose header comment carries the reasoning for the release-instead-of-fail change and the
one place it is deliberately not applied.

## Refs

Closes #755, #712, #734, #746, #745, #735, #689, #731, #741.

## Checklist

- [x] All ACs met / DoD passed
- [x] Green gate: typecheck · lint · format · full test suite · build
- [x] Docs + MCP note/memory updated
- [x] No AI trace
