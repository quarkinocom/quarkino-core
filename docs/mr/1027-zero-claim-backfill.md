# #1027 — the endpoint test files `conventions.test.ts` could not see

Closes #1027. Closes #1036.

`conventions.test.ts` reads a test file's endpoints out of its `describe` titles. **39 of 228
endpoint test files named no endpoint in any title**, and a file that names none escapes _both_ of
that meta-test's rules — the orphan rule skips it explicitly (`// a helper-style describe; the rule
below covers writes`) and the round-trip rule then skips it too, because `methodsIn()` reads the
method out of **the same titles** and returns `[]`. The stated fallback is the source of truth that
already failed.

## What ran

|                                                                       |                                                                              |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `npm run typecheck`                                                   | green (four tsconfigs)                                                       |
| `npx vitest run test/endpoint/{admin,auth,health,order,orders,roles}` | 166 files · **4149 passed · 137 skipped** (4286)                             |
| `npx vitest run test/endpoint/_meta/`                                 | 21 files · **152 passed** — 146 before, the six new rules are the difference |

Those are the six areas this branch touches. **No `src/` file changed and no test assertion
changed**: every edit is a `describe` title, plus the new registry, its fixture, and the rules that
read it.

Run against `origin/main`, rebased onto it, and **re-run immediately before the push** — which
matters here more than usual. The new rule fails an endpoint test file that names no endpoint, so
any file another lane merges in the meantime is a file this branch can turn red. Two arrived during
the rebase (228 files → 230) and both name their endpoints; the declared eighteen are unchanged.

## The triage, and why it is not a rename script

My first pass extracted every URL each file touches and matched it against the inventory, intending
to generate titles from it. `admin/field-metadata.test.ts` came back claiming thirteen endpoints. It
_touches_ thirteen — it creates a content type, adds a field, creates a profile field — but it is a
test **of** five, and the other eight are fixture.

**Invisible is bad; falsely visible is worse.** An unticked row sends somebody to look at an
endpoint; a wrongly ticked one sends them away. So every file here was triaged by reading its header
comment and its `describe` titles — what the file is a test _of_ — rather than by what it calls.

That produced a clean split, and it is close to half and half:

- **16 files are endpoint-shaped** — a test of a resource surface. Those now name an endpoint.
- **18 files are rule-shaped** — one claim asserted _across_ many endpoints. `user-erasure.test.ts`
  derives its assertions from `personal-data.ts` and iterates them at test time: it is a test of the
  **map**, not of a route. `entry-visibility.test.ts` is "one test per channel it could leak
  through". `role-guards.test.ts` is four guards on the grant path. Renaming any of those would be a
  lie with a tick beside it.

## Four files left this branch on the rebase, and one of them proved the registry

`admin/labels.test.ts`, `admin/remarks.test.ts`, `admin/coupon-rulebooks.test.ts` and
`orders/order-handover.test.ts` were renamed by their own bundles (!252, !256, !261, !262) while
this sat in review, with **nested per-endpoint describes** rather than one claim at the top — which
is the better job, because their titles come from doing the QA and mine came from a backfill. All
four of my renames are dropped.

`orders/order-close.test.ts` was twice offered as an overlap and is **not** one: !254 added a second
describe to it and no endpoint-shaped title, so on `origin/main` it still claims nothing. That rename
stays, and dropping it would have left the file zero-claiming and undeclared — failed by the very
rule this MR introduces, in the merge that introduces it.

The reason that was easy to get wrong, including by me: the rule reads `describe(` at **any**
indentation. My first check grepped `^describe(`, at column zero, and therefore reported that _none_
of the candidates had been renamed when several had, nested at indent two. **An instrument that
disagrees with the rule it is checking is worse than no instrument**, because the disagreement is
silent exactly where the rule is doing work. I caught it only because one file behaved in a way
`^describe(` could not explain.

🔴 **And `admin/label-operators.test.ts` turned my own declaration into a stale exemption.** Lane 4's
`d3fce8af` gave it nested endpoint titles while this sat in review, so on rebase it was both declared
here _and_ claiming endpoints. **Direction 3 fired, named the file, and said to take it off the
list** — in the wild, on somebody else's commit, before this branch merged. A registry that only
fails when its own author is careless is a checklist; one that catches a stranger's unrelated commit
is a control. Removed: **18 declared, 18 zero-claiming.**

## A tick from this MR is a visibility claim, not a coverage claim

Lane 4 found a file with one `it` titled _"lists, creates, reads and edits a draft"_ covering four
endpoints and checking one status code each. Re-titling such a file is **correct** — it genuinely is
a test of those four — and the matrix tick is still misleading. That is a harder case than the
`field-metadata.test.ts` one above: there the rename would have been wrong, here the rename is right
and the tick is thin anyway. Nobody does anything wrong and the marker is still false.

I tried to name which of my own renames land on smoke-shaped files and **could not do it honestly.**
A scan for `it` blocks touching three or more URL shapes returns 18 candidates across 6 files — but
every one I read is a test that legitimately needs several endpoints to build its scenario (create a
redirect, then request it; create a role, then use it). My proxy cannot separate _"a smoke test
covering four endpoints"_ from _"one endpoint's scenario that needs three calls to set up"_, which is
the same failure I am warning about two paragraphs above. Lane 4 found theirs by **reading the `it`
title**, which was self-describing; nothing in mine is.

So: the population exists, it is not measured here, and lane 4 is counting it for #1027. **Nothing
in this MR should be read as a claim that a renamed file is well covered** — only that a rule can now
see it.

## The rule the renames follow: name what the file is about, not everything it covers

A single accurate claim per file is enough to make it **visible and judged**, and that is this
change's goal. Several of these files cover a whole resource — `upload-policies.test.ts` reaches seven
endpoints — and decomposing each into per-endpoint describes would be a 200-line re-indentation for
a naming fix, with a per-`it` judgement call behind every one.

So each renamed file claims the endpoint it is most a test of, preferring a **write** where the file
tests writes, so the round-trip rule actually fires. Under-claiming is safe here: `INVENTORY.md`'s
`☑ tests` tick comes from a scenario document's `test:` field, not from these titles, so nothing is
falsely ticked. Recording which _other_ endpoints a file covers is a scenario document's job — an
M30 bundle's, not this backfill's.

## The other half: a declaration that cannot rot

The eighteen rule-shaped files are declared in **`test/endpoint/_meta/cross-cutting.ts`**, and the
orphan rule's `continue` becomes a failure.

A registry rather than a marker comment, deliberately: a marker comment is a substring match over
file text, which is #1037 — a rule a comment can satisfy. This is a declaration with a reason
attached, in the house style of `scoped-tables.ts` and `org-scope-predicates.ts`.

It fails in **four** directions, so it cannot decay into an exemption list:

|                                                           |                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| a file naming no endpoint that is **not** declared        | fails, naming it and saying what to do                                         |
| an entry naming a file that **no longer exists**          | fails — a deleted test must not leave an excuse for the next file at that path |
| an entry for a file that **does** name an endpoint now    | fails — the declaration is stale and comes off                                 |
| a reason **too short to say what the file tests instead** | fails                                                                          |

The last is the one that matters over time. _"This is cross-cutting"_ is not a reason — the path
already says that much. An entry whose reason could be "it tests several endpoints" is one that
should have been a rename, and a list of one-word excuses is how this becomes the thing it was meant
to replace. So each of the eighteen says what the file is a test **of**:

> `admin/user-erasure.test.ts` — _"that the database agrees with `personal-data.ts` — the assertions
> are DERIVED from the map and iterated at test time (#548). It is a test of the map. A model added
> to the schema and not to the map fails here, which a list of endpoints could never do."_

**The new fixture is the branch the meta-test never had.** `__fixtures__/names-no-endpoint.txt` is a
file whose describes name no endpoint, and the non-vacuity block now asserts two things about it:
that the new rule fires, **and that `violatesRoundTrip` is blind to the very same file**. That second
assertion is the whole mechanism in one line, and it is the reason the orphan rule could not delegate
to the rule below it.

### Four sabotages, four red

| sabotage                                                     | result                                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| rename one declared file's key                               | **two** rules red — the file is undeclared _and_ the entry names nothing |
| declare `admin/permissions.test.ts`, which names an endpoint | red: "the declaration is a stale exemption"                              |
| shorten a reason to `"cross-cutting"`                        | red: "these declarations do not say what the file is a test OF"          |
| (the first covers the missing-file rule)                     |                                                                          |

## The renames

| file                                   | now claims                                                     |
| -------------------------------------- | -------------------------------------------------------------- |
| `admin/field-metadata.test.ts`         | `GET /admin/field-metadata/content/{key}`                      |
| `admin/item-field-admin.test.ts`       | `DELETE` + `PATCH /admin/content-fields/{id}`                  |
| `admin/organizations.test.ts`          | `POST /admin/organizations/{id}/invitations`                   |
| `admin/permission-explain.test.ts`     | `GET /admin/permissions/explain` (three describes)             |
| `admin/permissions.test.ts`            | `GET /admin/permissions`                                       |
| `admin/profile-field-metadata.test.ts` | `GET /admin/field-metadata/profile`                            |
| `admin/profile-fields.test.ts`         | `POST /admin/profile-fields/`                                  |
| `admin/redirect-resolution.test.ts`    | `POST /admin/links/redirects`                                  |
| `admin/setting-overrides.test.ts`      | `GET /admin/settings/{key}`                                    |
| `admin/upload-policies.test.ts`        | `PATCH /admin/upload-policies/{id}`                            |
| `admin/user-session-revoke.test.ts`    | `DELETE …/sessions/{sessionId}` + `POST …/sessions/revoke-all` |
| `admin/user-sessions.test.ts`          | `GET /admin/users/{id}/sessions`                               |
| `auth/auth-config.test.ts`             | `GET /auth/config` (two describes)                             |
| `health/readiness-bounded.test.ts`     | `GET /health/ready`                                            |
| `orders/order-close.test.ts`           | `POST /admin/orders/{id}/close`                                |
| `roles/roles.test.ts`                  | `PUT /admin/roles/{id}/capabilities`                           |

**The round-trip rule did not go red on any of them.** Every one already contains `prisma`, which
is worth stating rather than celebrating — see the note on #1037: the marker is a substring, and a
file that imports the client for fixtures satisfies it. Measured across the whole tree, 153 files
claim a write endpoint, 91 assert through a kit helper, 61 read back with the client directly, and
**one** — `auth/two-factor-webauthn-options.test.ts` — reads nothing back and passes on its import
line, because its endpoint mints a token and writes no row. That is the same shape as
`POST /media/uploads/local`, found the same day by an unrelated route.
