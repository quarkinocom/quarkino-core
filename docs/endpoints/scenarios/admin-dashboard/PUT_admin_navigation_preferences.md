---
id: PUT /admin/navigation/preferences
auth: admin
feature: "—"
test: test/endpoint/admin/dashboard-and-navigation.test.ts
dependsOn:
  - GET /admin/navigation/
settings: []
i18n: n/a
notes: "Per-admin hide/pin. A stored preference naming a forbidden item never reveals it — fail-closed."
---

# PUT /admin/navigation/preferences — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/dashboard-and-navigation.test.ts`

The answer carries `hidden` (F-228): what the admin hid and may still reach, so a panel can offer it again
(showing one is a save without its key). `test/integration/admin-navigation.test.ts` covers it.

## What is left out is kept

Each of `pinned`, `hidden` and `order` replaces what is stored for it; one left out of the body stays as it
is, and an empty one clears it. The answer, and `GET /admin/navigation/`, carry the stored `order`, naming
only what the admin may still reach.

## A preference is not a permission

An admin may hide an item they are allowed to see, and pin one to the top. What they may **not** do
is grant themselves an item by naming it: the preference is applied **after** the capability filter,
so a stored key for something they cannot reach stays invisible.

That ordering is the whole safety property, and it has to survive a capability being revoked later —
the preference outlives the grant, and the recomposed tree must still fail closed.

This is **already covered**, thoroughly, by `test/integration/admin-navigation.test.ts`:

| what it asserts                                                      | why it matters                                     |
| -------------------------------------------------------------------- | -------------------------------------------------- |
| a saved preference is reflected as hide + pin on the recomposed tree | the write reaches the read                         |
| an unknown or forbidden item key is refused with 400                 | a preference cannot name what it may not see       |
| a **stored** preference naming a forbidden item never reveals it     | fail-closed after the fact, not only at write time |
| preferences are per-admin and cascade on delete                      | one operator's arrangement is not another's        |

Referenced rather than duplicated — two tests of one rule disagree the day the rule changes. This
bundle adds nothing here, and says so rather than padding the count.

## Not applicable

`notfound`, `conflict`, `list`, `locale`, `feature-gate`, `ratelimit`, `pii`.

| #   | Given / When                         | Then                                                        | Class |
| --- | ------------------------------------ | ----------------------------------------------------------- | ----- |
| —   | _(covered by the integration suite)_ | see the table above; this bundle adds no duplicate scenario | —     |
