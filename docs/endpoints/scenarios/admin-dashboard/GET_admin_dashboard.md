---
id: GET /admin/dashboard/
auth: admin
feature: "—"
test: test/endpoint/admin/dashboard-and-navigation.test.ts
dependsOn:
  - PUT /admin/dashboard/layout
settings: []
i18n: per-locale
notes: "Composes the saved arrangement; a widget that has left the registry or lost its capability is dropped, never a 500."
---

# GET /admin/dashboard/ — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/dashboard-and-navigation.test.ts`

## Composed, and forgiving on purpose

This reads the operator's saved arrangement and resolves each tile. It is the endpoint that has to
survive the passage of time: a widget can leave the registry between releases, and a capability can
be revoked between logins.

So it **drops** what it cannot resolve rather than failing: the operator loses a tile, not their
dashboard. The write side is strict for the same reason the read side is lenient — refuse it while
the operator is looking at it, tolerate it afterwards.

Widget-level failure is soft in the same spirit: a resolver that throws degrades its own card and
never takes the response with it. That is covered by `test/integration/admin-dashboard-e2e.test.ts`
and referenced rather than duplicated here, along with the starter-layout seeding and the
`private, no-store` cache header.

## What this bundle adds

The round-trip from the write: an arrangement saved through `PUT /admin/dashboard/layout` comes back
here with its per-placement title, which is the assertion that ties the two endpoints together. A
save that echoed correctly and stored nothing would pass a status check and fail this one.

## Not applicable

`validation` (no body), `notfound`, `conflict`, `list` in the pagination sense, `ratelimit`.

## 🔴 One cached tile, every language (#20 D14, D-012 G)

A tile's title and its fixed row labels (a list's "Total", "Draft") are put in the reader's language
after the widget cache, never inside it, so the cache holds keys and literals and one cached answer
serves every language. A tile's own title is the admin's words in every language, with a null
`titleKey`. The rows below are in `test/endpoint/admin/dashboard-labels.test.ts`.

| #   | Given / When                                             | Then                                                                                                                                                                         | Class              |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S9  | an arrangement saved with a per-placement title          | it comes back composed, with the title — the write's round-trip                                                                                                              | happy + round-trip |
| S10 | a save was refused just before                           | the previous arrangement is still the one returned                                                                                                                           | round-trip         |
| L1  | 🔴 a hard read in `fa`, then soft reads in `en` and `fa` | both soft reads are cache hits (`stale: true`), each in its reader's language: title, row labels, `deltaLabel`, check labels, the audit feed's `actionLabel` beside its code | locale + cache     |
| L2  | a tile saved with its own title, read in `fa`            | the admin's title, `titleKey: null`                                                                                                                                          | locale             |
