## Summary

**M33 T33.1a → T33.3a: the access model stops being compiled in.** Roles are rows an
operator edits, permissions are `resource.action` pairs generated from the registries the
system already has, a record can belong to a person, and the `AdminRole` enum is gone.

Twenty-two commits, ten tasks and one follow-up the owner approved mid-flight. **366 test
files / 2756 tests green**, 412 endpoints, lint / typecheck / inventory / bundle-map clean.

Owner decision taken before any code: **Organizations are in scope** — _"if tomorrow we want a
marketplace or a platform serving organisations and vendors, we should not have to come back
and refactor."_ T33.4x/T33.5x are the remaining half of the milestone and are not in this MR.

## What landed

| Task            |                                                            |
| --------------- | ---------------------------------------------------------- |
| **T33.1a** #129 | `Role` / `RoleCapability` / `RoleAssignment`, with `level` |
| **T33.1b** #130 | Capabilities resolved from rows, cached per user           |
| **T33.1c** #131 | The roles admin surface — create, grant, assign            |
| **T33.1d** #132 | The four escalation guards + the lock-out floor            |
| **T33.1e** #133 | One authorisation answer per request                       |
| **#537**        | The column and enum dropped (breaking, owner-approved)     |
| **T33.2a** #134 | The action vocabulary and resource-key convention          |
| **T33.2b** #135 | The generated catalog, with two boot guards                |
| **T33.2c** #136 | All 39 coarse hooks migrated, in five tranches             |
| **T33.2d** #137 | `GET /admin/permissions`                                   |
| **T33.3a** #138 | Record-level scope                                         |

## The defects this found, rather than introduced

**Two surfaces were lying to the panel.** `GET /admin/me` and the admin login response both
advertised `capabilitiesFor(adminRole)` — so an admin whose roles had been narrowed was shown
the **old, wider set** and then refused when they used it. Both report the resolved set now.

**The lock-out floor had a second door standing open.** The guard ran on role writes only, so
**deactivating** the sole holder of `instance:manage` locked the instance out just as surely
as revoking the grant. Deactivation guarded "last admin" but never "last administrator".

**`audit:read` would have gained write access to the audit log.** Nineteen of the twenty
legacy capabilities end in `:manage`; that one does not. A generated alias table would have
handed it a manage expansion — over the one record whose entire value is that nobody can edit
it. Its expansion is read-shaped, and a test names each write verb it must not contain.

**The order desk could have redrawn its own process.** Mapping the workflow routes to
`orders.config` collapsed a separation the tests were guarding: FULFILLMENT holds
`orders:manage`, and would have been able to rewrite how fulfilment works. The graph is its
own resource now, and the alias table grew a `readOnlyResources` field to say so.

## Guards, and what they caught

The boot guard from T33.2b **paid for itself the same day**. The mechanical route migration
minted five permissions that do not exist — the app refused to start and named each. Without
it those routes would have shipped requiring a permission nobody can hold, surfacing as an
unexplainable 403 in production. Two were a wrong mapping; three were a wrong **model** — a
route that creates a _currency_ was asking for `settings.create`.

Every guard in this MR was verified against a deliberate regression, not only seen passing:

- `role-writes.test.ts` — only one module writes role data, so the cache bust cannot be
  forgotten. It also asserts the designated writer really writes, so the rule cannot go vacuous.
- the enum-reader ratchet, then the coarse-hook ratchet — both with a **staleness** assertion,
  which is what caught a hand-written baseline that invented entries and missed two real ones,
  and later a comment that would have left a phantom entry nobody could clear.
- the substring and sibling-key collisions from the Quark precedent, written **before** the
  matcher: a grant of `content.` covered content-anything there, and `orders.vi` was satisfied
  by `orders.view`.

## Three corrections to the breakdown, recorded rather than absorbed

**T33.1e was estimated `S` and is not.** 164 references in 26 source files, 21 in `prisma/`,
236 across 89 test files — plus a breaking API change and a security setting whose stored JSON
is keyed by role name. Split into #537 with the two decisions named, rather than smuggled in.

**`Entry` already had an owner column.** The breakdown said it had none. `authorId` was there;
adding a second would have left two columns meaning the same thing.

**The join table could not be called `UserRole`.** That name is already an enum on this schema.

## The 2FA rule the enum could not express

`two_factor_policy` is stored JSON keyed by role. A user may now hold several roles, so the
combining rule had to be decided rather than inherited. Owner-approved: **the strongest mode
among the roles that have an entry wins**, and a role with **no** entry is silent — so a custom
role an operator invents can never weaken the policy of a role the same person also holds.
Strongest-wins is the conservative direction: being too strict costs an operator a second
factor they did not have to enrol; being too lax leaves a privileged account without one.

## Migrations

Four, each verified on the real dev database: the role tables with their backfill; the 2FA
key re-key (handling both shapes the value can take, leaving anything malformed alone); the
column drop with a last-chance backfill; and no new owner column, because one existed.

## Not in this MR

- **Orders record-scoping** — the recipe applies unchanged; separate surface, separate tests.
- **The inventory's Auth column** — filed as #538.
- **T33.4x / T33.5x** — Organizations, the expensive half the owner put in scope.

## Verification

`npm run lint` · `npm run typecheck` · `npm run format:check` · `gen:inventory:check` ·
`gen:bundles:check` — clean. **366 files / 2756 tests.**
