## Summary

Completes M33's record-level access work: T33.3b gives an entry a per-record visibility list
honoured on every surface it could leak through, and T33.3c turns the rule into a test that fails
when someone forgets it. Both closes the milestone's third product task, #33.

From: `EntryStatus` is the only thing that decides who sees an entry, and "read paths narrow by
the caller" is a sentence in a document.
To: a restricted entry is absent from every read channel, and the rule names the function that
breaks it.

## Scope

Five commits. Closes #139, closes #140.

## Key changes

### T33.3b — per-entry visibility (#139)

`Entry.visibleToRoleIds` — **empty means no restriction**, which is what every existing row means,
so the migration is a default-backfill and an instance that never uses the feature is unchanged
(AC5).

| Viewer                                        | Sees                                                    |
| --------------------------------------------- | ------------------------------------------------------- |
| The public, and any caller with no admin role | Unrestricted rows only                                  |
| An admin                                      | Unrestricted rows, plus rows listing one of their roles |
| A holder of `instance:manage`                 | Everything                                              |

Honoured on: admin list (both branches), admin detail, admin search, public list, public detail,
public search, sitemap, breadcrumb, reference resolution, translation-sister lookups, and the bulk
endpoint.

Three decisions worth reading the code for:

- **The rule ships in two forms.** `whereFor()` returns a Prisma fragment, `sqlFor()` the
  equivalent SQL predicate, because two read paths are raw SQL. Both return the permissive value
  (`{}` / `TRUE`) when they do not narrow, so callers AND them in unconditionally — a caller who
  has to _decide_ whether to apply an access rule is a caller who can decide wrong.
- **`instance:manage` is exempt.** Without it, a row restricted to a since-deleted role is
  unreachable by every human being while still holding its unique `(type, locale, slug)` — a
  data-loss shape, not an access rule. It grants nothing new: that holder can already assign
  themselves any role. The lock-out floor from T33.1d guarantees a holder always exists.
- **Deleting a role never empties a restriction.** That tidy-up is the one obvious change here
  that would be a security bug: a row restricted to that role alone would end up with an empty
  array, empty means unrestricted, and deleting a role would publish the content it was hiding.
  The id stays, matches nobody, and the install tier repairs it. Reassignment is the exception and
  _moves_ the id to the target, so operators who were just reassigned keep what they could see.

The bulk guard is atomic and sits with the pre-mutation guards rather than in the per-record loop.
A half-applied batch is bad; the deciding reason is that a per-record refusal would name exactly
which ids the caller may not see, one row at a time, turning the endpoint into an enumeration
oracle. A single count discloses only how many, which they already knew.

### T33.3c — the scope meta-test (#140)

Two rules, not one:

1. a read over an ownable model **accepts** the access rules, or is declared deliberately unscoped
   with the reason it is safe;
2. a read that accepts them **applies** them.

`OWNABLE_MODELS` is the single declaration, and declaring a model is what starts the obligation.

### A defect found and fixed on the way

`searchEntries` — the `?q=` branch of the admin entry list — was handed T33.3a's `scope` fragment
and never read it, because a raw-SQL query cannot apply a Prisma fragment and nothing said so. A
scoped admin who typed into the search box would have seen every author's rows.

**It has never fired.** Roles still grant the twenty coarse capabilities and the alias expansion
never appends a scope suffix, so `scopedWhere` returns `{}` in production today. Latent, not live
— and it would have gone live silently on whichever commit first issues a scoped grant. T33.3a's
own tests missed it because they asserted against Prisma rather than through the route.

Fixed structurally: `listEntries` now takes the pair `{ where, sql }` from `scopedQuery()`, so the
type system refuses a caller who supplies one half.

## Testing & verification

- Green gate after rebase onto `main`: **370 files / 2804 tests** (was 369 / 2796 on `main`)
- 18 route-driven channel tests, 18 rule unit tests, 8 meta-test rules
- **Every guard verified against a deliberate regression, not just seen passing:**
  - removing the FTS clause and the sitemap filter fails exactly the two channel tests that name them
  - removing the `?q=` fix makes the meta-test fail naming `searchEntries()`
  - declaring a model ownable with no scoped reader fails two rules, naming the model and the function
- `npm run build`, `gen:inventory:check` (412 endpoints), `gen:bundles:check` (58 bundles) all clean

## Behavior / compatibility

Backward compatible by construction: every existing row has an empty list, and empty means no
restriction. An instance that never sets a restriction behaves exactly as before.

The input-bounds ratchet caught the new array on the way in; the ids carry a `maxLength` like
every other request input.

## Migrations & ops

`20260824120000_entry_visibility` — adds `visible_to_role_ids TEXT[] NOT NULL DEFAULT '{}'` and a
GIN index. Default-backfilled, no data migration, no downtime concern.

## Security 🔒

This is the security content of the branch.

- A single record that fails the check is a **404, never a 403** — a caller must not learn that a
  record they may not see exists.
- The rule is enforced **in the query**, so the pagination `total`, `skip`/`take` and every
  aggregate operate on exactly the visible set. The channel tests assert the total, not just the
  rows, because that is the assertion that fails if this ever becomes a post-fetch filter.
- The bulk endpoint discloses a count, not a list (see above).
- An unknown role id is refused at write time: no foreign key can back an array column, so a typo
  would otherwise persist as a restriction nobody can satisfy.
- The response schema declares the field explicitly — `fast-json-stringify` drops what a response
  schema does not mention, so the panel would otherwise read back an entry that always looks
  unrestricted.

## Reviewer guide

Start with `src/services/authz/visibility.ts` — the rule and the reasoning behind both of its
forms. Then `test/endpoint/_meta/scope-conventions.test.ts`, which is the part that outlives this
branch. `test/endpoint/admin/entry-visibility.test.ts` is the per-channel evidence.

## Refs

- #139 T33.3b · #140 T33.3c · closes the product task #33
- `docs/authorization.md` gained a "Per-entry visibility" section
