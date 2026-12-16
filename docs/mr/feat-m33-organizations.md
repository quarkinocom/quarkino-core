## Summary

T33.4a — a company as a first-class party, so one account can act inside several with a different
role in each. The milestone's expensive, hard-to-reverse decision, and the one the owner put in
scope now precisely so that a marketplace or multi-vendor platform does not force a refactor later.

From: an entry belongs to a person, `CustomerTaxProfile` holds a VAT id against a **user** — already
the wrong shape for a company buying on behalf of staff — and there is no notion of a company at all.
To: `Organization` and `Membership` as their own tables, with a root organisation the database
itself guarantees.

## Scope

Two commits. Closes #141.

## Key changes

### `Organization` is its own table — the central refusal

The precedent platform put people and companies in one `persons` table; its own migration shows
`user_id` and `organization_id` both referencing it, and that unification is the recorded source of
its problems. Every query then has to remember which kind of row it is looking at, and the ones
that forget are the bugs.

**AC6 is asserted structurally, not by reading the schema file.** The test queries
`information_schema` and proves no foreign key runs between `users` and `organizations` in either
direction — neither is the other's identity — and that `memberships` is the only thing joining them.

### The root organisation is created by the MIGRATION, not the seed

Every existing user is made a member in the same statement. Putting it in `prisma/seed` was the
obvious alternative and is weaker in the way that matters: the whole point of the root organisation
is that no code path needs a "when there is no organisation" branch, and a guarantee that only holds
once a seed has been run is a guarantee with a gap in it.

Verified on the real dev database: 5 users, 5 memberships, root present.

### AC2 lives in Postgres, not in a service

A partial unique index allows at most one root; a `BEFORE DELETE` trigger refuses to delete it. Same
reasoning as T33.1d's lock-out floor, one level lower: the guarantee has to hold for the seed, for a
console session, and for an endpoint nobody has written yet.

### Two statuses that stay separate

The membership's own standing and the organisation's. Collapsing them would lose the difference
between "we suspended her" and "we suspended the company", and the second has to be undoable without
having to remember what the first said.

**The organisation can only ever narrow.** A suspended or archived organisation suspends every
membership in it (AC5); an active one never revives a suspended membership. The same rule the
visibility work settled on one level up — the failure mode is always less access than expected, which
somebody notices, rather than more, which nobody does. Reactivation restoring each membership's own
declared status is asserted, not assumed.

### `CustomerTaxProfile` stays personal

An organisation carries its own `vatId` / `vatIdCountry` / `registrationNumber`. One profile row
serving either owner, keyed by whichever column is not null, is the `persons` shape this milestone
refused. The semantics differ too: a declared business status and an exemption certificate belong to
a person; a VAT id is an attribute of the company.

The validation columns are duplicated in **shape, not in truth** — each row validates its own id and
neither can go stale against the other. Which one a checkout reads for an order placed on behalf of
an organisation is **T33.5c's** decision, recorded as such in the breakdown.

## Testing & verification

- **371 files / 2819 tests green**; lint, typecheck, format, build all clean
- 15 new tests, at least one per acceptance criterion, against the real database
- AC1's regression net is the pre-existing suite run unmodified after the migration
- AC1 and AC2 additionally verified by hand against the dev database before any test existed
- No schema drift from this work: the only difference between schema and dev database is a stray
  `owned_by_id` column that predates it and appears in no migration

## Migrations & ops

`20260824150000_organizations_and_memberships` — two enums, two tables, the partial unique root
index, the root-delete trigger, and the data step that creates the root organisation and enrols
every existing user.

**Hand-written, deliberately.** `prisma migrate diff` can only diff against the live dev database
here (no `shadowDatabaseUrl` is configured) and that database has drifted, so the generated script
opened with `DROP COLUMN` for two shipped columns. A migration is not a place to accept a diff you
have not read.

## Behavior / compatibility

No behaviour changes. Nothing reads the new tables yet — T33.4b resolves the acting organisation and
T33.4c builds the lifecycle. Existing access is untouched, which is AC1.

`resetDatabase` truncates the two new tables and then **restores** the root organisation: `TRUNCATE`
does not fire the row-level trigger that refuses a root delete, so without this the suite would run
in a state the migration says cannot exist. The #533 reset guard now distinguishes an invariant from
a leak — the expected count is declared and asserted exactly, so a second organisation surviving a
reset still fails.

## Security 🔒

- The root organisation cannot be deleted or duplicated, enforced at the database.
- An organisation's status can only narrow access, never grant it.
- A deleted role sets the membership's role to null rather than removing the membership: the person
  is still in the company, they simply hold no back-office role there.
- No endpoint is added by this task, so no new surface is exposed.

## Reviewer guide

Start with the `Organization` / `Membership` block in `prisma/schema.prisma` — the reasoning lives
there rather than in the commit messages. Then the migration, especially its last two statements.
`test/integration/organizations.test.ts` is the evidence, and its AC6 case is the one worth reading
twice.

## Refs

- #141 T33.4a · breakdown: `docs/milestones/M33-roles-permissions-organizations.md`
- Next: #142 (T33.4b — acting-organisation resolution)
