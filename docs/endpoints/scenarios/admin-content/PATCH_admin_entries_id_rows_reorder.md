---
id: PATCH /admin/entries/{id}/rows/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/entry-layout.test.ts
dependsOn:
  - GET /admin/entries/{id}/rows
settings: []
i18n: n/a
notes: "AC6 and AC7. This is the FIFTH surface in the reorder family and the only one that gets it right — assertSameSet refuses a subset, a superset and a duplicate. #968 closed: the version refusal is its own message again, and a server fault inside the transaction is a 500."
---

# PATCH /admin/entries/{id}/rows/reorder — scenarios

- **Auth:** admin · **Permission:** `content_types.edit` · **Feature:** none
- **Depends on:** `GET /admin/entries/{id}/rows`
- **Test:** `test/endpoint/admin/entry-layout.test.ts`

## The reorder family, and the one that is correct

Four surfaces in this milestone round have now been filed with the same defect — a reorder whose
guard checks **membership** without **completeness**, so a caller may send a subset and silently
renumber part of a page (#843, #881, #903, #936). This is the fifth, and it is the exemplar of the
fix rather than another instance:

```ts
function assertSameSet(actual: string[], requested: readonly string[], where: string): void {
  const have = new Set(actual);
  const want = new Set(requested);
  const same =
    have.size === want.size &&
    want.size === requested.length && // ← no duplicates in the request
    [...want].every((id) => have.has(id));
  if (!same) throw new Error(`${where}: the id set must match exactly`);
}
```

Three conditions, three failures refused: a subset (`have.size !== want.size`), a duplicate
(`want.size !== requested.length`), and an id from elsewhere. Anyone repairing the other four should
start here — the helper is already written, it is in the repository layer where the transaction is,
and it is used by both this endpoint and the block arrangement next door.

The repository's own comment states the reasoning the other four are missing: _"a partially
renumbered page is a corrupted one, and it is corrupted silently."_

## One request, one transaction — and the version is claimed inside it

AC6 and AC7 are the same mechanism seen from two sides. `claimVersion` is the first statement in the
transaction:

```sql
UPDATE "entries" SET "updated_at" = NOW() WHERE "id" = $1 AND "updated_at" = $2
```

A conditional update that affects zero rows means somebody else moved first, and the whole
transaction rolls back. So two editors arranging from the same version cannot interleave: the second
is refused `409`, and the first editor's ordering stands whole. It is also why a rearrangement that
dies partway leaves the page byte-identical — there is one transaction and no partial commit to
leave behind.

## Four refusals, three messages, and one of them is wrong

```
subset / duplicate / foreign id   → 400 BAD_REQUEST  "The arrangement does not match this page:
                                                      every row or block being rearranged must be
                                                      listed exactly once, and nothing else."
a stale but parseable version      → 409 CONFLICT     "Somebody else rearranged this page…"
rowIds: []                         → 400 REQUEST_VALIDATION  details.fields.rowIds = "Must have at
                                                      least 1 item(s)."
an unparseable version             → 400 BAD_REQUEST  the VERSION message, naming the value
```

The first line sharing one message across three failures is **correct** and worth saying so
explicitly: the sentence enumerates all three conditions, so it is accurate for each, and splitting
it would produce three messages that say the same thing.

The last line is #968, closed. `parseVersion` throws a `BadRequestError` carrying
`layout.version_invalid` — _"“{value}” is not a version this page was ever read at."_ — and it used
to be evaluated **inside** `runRearrangement`'s callback, whose `catch` replaced every non-conflict
error with the arrangement message. An editor whose row list was perfect was told to go and check
their row ids, and the key was unreachable from every route in the codebase.

The repair is in the `catch`, not in the call order: `assertSameSet` raises a typed
`LayoutArrangementMismatch` now, the wrapper translates **that** and `LayoutVersionConflict` and
**re-throws everything else**. The parse also moved out of the callback, but that half is the weaker
one — sabotaging only it leaves the scenario green, and it is worth knowing which half is
load-bearing before relying on either.

Row 12 is the other side of the same repair and the half a status-code test cannot see: the
wrapper's old `catch` gave every error a 400, so a constraint violation, a dropped connection or a
Prisma fault inside the transaction reached the editor as their own mistake and never appeared in
any 5xx rate.

## What is already covered elsewhere

`test/integration/layout-rearrange.test.ts` owns the eight-block reorder in one transaction, the
history-batch count, the injected mid-transaction failure, the two-concurrent-editors conflict, the
stale version with no concurrent writer, and the row reorder refusing an id set that does not match
the level. This file owns the wire contract: the four refusals told apart by code and message, the
unchanged-after-refusal round-trip, and the status classes.

## Scenarios

| #   | Given / When                                    | Then                                                         | Class        |
| --- | ----------------------------------------------- | ------------------------------------------------------------ | ------------ |
| 1   | Three rows reversed, with the version just read | 200; the returned composition is in the new order            | `happy`      |
| 2   | The same order sent again with the new version  | 200 — a reorder is idempotent given a fresh version          | `happy`      |
| 3   | Read back through `GET …/rows`                  | the persisted `sortOrder` matches, 0-based and contiguous    | `round-trip` |
| 4   | 🔴 A subset of the level's rows                 | 400 `BAD_REQUEST` with the arrangement message               | `validation` |
| 5   | 🔴 The full set with one id repeated            | 400 — a duplicate is refused, not deduplicated               | `validation` |
| 6   | The full set plus an id from another entry      | 400                                                          | `validation` |
| 7   | The composition after each of those three       | unchanged, in the original order                             | `round-trip` |
| 8   | `rowIds: []`                                    | 400 `REQUEST_VALIDATION` naming `rowIds`                     | `validation` |
| 9   | A body with no `expectedVersion`                | 400 `REQUEST_VALIDATION` naming it required                  | `validation` |
| 10  | 🔴 A stale but parseable version                | 409 `CONFLICT`, and nothing moved                            | `conflict`   |
| 11  | An unparseable version                          | 400 `layout.version_invalid`, naming the value (#968 closed) | `validation` |
| 12  | A fault injected inside the transaction         | 500 — a server fault is not relabelled a client error (#968) | `validation` |
| 12  | An unknown entry id                             | 404                                                          | `notfound`   |
| 13  | An entry whose type never turned layout on      | 400 naming the switch                                        | `validation` |
| 14  | No cookie, then a garbage token                 | 401 both times                                               | `unauth`     |
| 15  | An admin without `content:manage`               | 403 `FORBIDDEN`                                              | `forbidden`  |
| 16  | 🔴 An editor acting in A reorders B's page      | **should** 404; today 200 — `skip`, #966                     | `ownership`  |

**Not applicable.** `list`, `locale`, `pii`, `ratelimit`, `feature-gate`.
