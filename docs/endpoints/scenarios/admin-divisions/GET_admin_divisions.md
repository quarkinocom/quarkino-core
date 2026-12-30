---
id: GET /admin/divisions/
auth: admin
feature: "—"
test: test/endpoint/admin/divisions.test.ts
dependsOn:
  - POST /admin/divisions/
settings: []
i18n: n/a
notes: "`parentId=` (empty) asks for the ROOTS; an absent parentId does not filter by parent at all."
---

# GET /admin/divisions/ — scenarios

- **Auth:** admin · **Permission:** `divisions.list` (expanded from `settings:manage`)
- **Test:** `test/endpoint/admin/divisions.test.ts`

## `parentId=` and no `parentId` are different questions

An empty `parentId` asks for the roots; an absent one means _do not filter by parent at all_. A nullable
string could not tell them apart, which is why the parameter is a plain string and the empty value is
load-bearing.

## The default order is what the operator arranged, then the name

`["sortOrder", "name"]`, with `id` as the final tiebreak. A panel opening a sibling set wants the
arrangement somebody made; equal `sortOrder` falls to the name rather than to insertion order.

**Equal `sortOrder` used to be the normal state**, because `createDivision` wrote none and the column
defaults to `0` — so the first key never did anything and the whole set fell to the name. The create
appends now (#936 census), which means the default order is the arrangement for every row written
since, and S2 asserts BOTH halves in sequence: the arranged order first, then the name tiebreak over a
tie made directly in the database, because no endpoint can produce one any more.

🔴 **The fixture has to make creation order and name order disagree.** Declaring siblings
alphabetically makes the two agree, and a sabotage on either key would then change nothing observable.
This one declares `Zeta` before `Alpha` under a parent that already holds `Iran`, so the arranged
answer (`Iran, Zeta, Alpha`) and the tiebroken one (`Alpha, Iran, Zeta`) are different sequences and
neither is the other.

| #   | Given / When                                                                           | Then                                                                                          | Class              |
| --- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------ |
| S1  | `?page=0` · `?pageSize=101` · `?sort=path` · `?depthFrom=2`                            | 400 each; the bad sort names what it accepts; the unknown key is refused rather than ignored  | validation         |
| S2  | siblings declared out of alphabetical order; then the same set forced to a tie         | 🔴 first the arranged order, then alphabetical — two different sequences, one per sort key    | happy · list       |
| S3  | `?level=CITY`, then `?countryCode=IT`                                                  | each narrows to the one row                                                                   | list               |
| S4  | an admin without `settings:manage`, then no cookie                                     | 403, then 401                                                                                 | forbidden · unauth |
| S5  | six siblings, `?pageSize=2`                                                            | 200; two rows and `total` 6 — a client never infers the missing rows from the array's length  | list               |
| S6  | `?parentId=` (empty)                                                                   | the roots, and only the roots                                                                 | list               |
| S7  | `?createdFrom=1405-01-01&dateCalendar=jalali`                                          | bounded at the instance's midnight, not UTC's                                                 | list               |
| S8  | a civil day the Persian calendar does not have; a calendar the contract never declared | refused rather than rolled; refused rather than ignored                                       | validation         |
| S10 | the roots, read in Persian, one translated and holding a child                         | `name` as written, `displayName` in Persian, `childCount` with retired children counted       | locale · happy     |
| S9  | `?isActive=false` · `?isActive=true` · `?packKey=ir`                                   | the retired place only · the others · the pack's row, with `sourceKey`, `packKey`, `isActive` | list               |
| S11 | a place with a Persian name, and one with none, read in English                        | `translations` is `{ fa: … }`, and `{}`                                                       | happy              |

Rows S5–S8 are proved by the blocks this file already carried from M54 T54.4 and are referenced rather
than rewritten.

**Not applicable.** `round-trip` (a read), `conflict`, `notfound`, `feature-gate`, `pii` (a place is not
a person), `ratelimit`.
