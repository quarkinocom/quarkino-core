---
id: GET /admin/navigation/
auth: admin
feature: "—"
test: test/endpoint/admin/dashboard-and-navigation.test.ts
dependsOn:
  - GET /admin/me
settings: []
i18n: per-locale
notes: "🔴 The sidebar is cross-checked against GET /admin/me's capability list in BOTH directions."
---

# GET /admin/navigation/ — scenarios

- **Auth:** admin, any · **Test:** `test/endpoint/admin/dashboard-and-navigation.test.ts`

## The sidebar is a claim, and it is the third one

`GET /admin/me` says what the operator may do. The sidebar says it again as a menu, and the widget
catalogue says it a third time as tiles. T30.52 held the first to what the guards actually enforce;
this bundle holds the other two to the same list.

Asserted in **both directions**, and the second is the one nobody reports:

- an item the capability list does not grant must not appear — a menu entry that opens a 403;
- an item the list **does** grant must not be missing — a screen the operator never learns exists,
  and the failure they cannot describe because they cannot see it.

🔴 The response carries **no** capability field: filtering happens server-side and the client
receives only what survived. So the check maps each returned item key back to what the registry says
it required, or it could only observe that something came back.

**`hidden` (F-228).** The answer also lists what the admin hid and may still reach (`key`, `label`,
`icon`, `path`, `group`), read off the same filtered tree: an item the capability filter or a disabled
feature dropped is never listed, so the list can reveal nothing the groups would not. The same field is in
the answer of `PUT /admin/navigation/preferences`.

## 🔴 Badge counts, and two caches under them

Issue AC 4 asks that badge counts be scoped to what the caller may see and computed rather than
cached stale. Neither half is quite what the code does.

**Scope.** `cases.pending_docs` resolves through `countPendingDocuments()`, which takes no
organisation and filters on none, while `CaseDocument` is organisation-scoped through its Case.
Measured: three pending documents across two organisations, one of them the caller's, and the badge
says three. `cases.open` one item over takes the organisation and says one — the control that keeps
the observation from being about the fixture.

🔴 **This is a recorded decision, not an oversight, and I first wrote it up as one.**
`test/endpoint/_meta/organization-scope-parent-reads.test.ts` carries the exemption with its reason —
_"an instance dashboard stat and an admin-nav badge — a number, never a row."_ I looked for a
justification in `badges.ts`, did not find one there, and concluded none existed, without checking
the registry whose whole job is to hold them. **When a fail-closed guard permits something, look for
its exemption before calling it a gap.**

What survives is smaller, and is a product question rather than a defect: a count is not a row, so
the disclosure is accepted — but the badge sits beside a nav item whose list is per-tenant, so an
operator clicking a badge of three lands on a page showing one. Raised as **#806**, which now asks
for that choice rather than reporting a bug.

**Freshness.** Badges are cached per `${organizationId}:${key}` for **30 seconds**, so "computed
rather than cached stale" describes an intention rather than the code. The cache is real, deliberate
and short; what matters is that it exists and that a reader of this document knows it.

That cache is also why the badge VALUE is asserted against the resolvers rather than the nav
response: it is not reset between tests the way the database is, so the number in an HTTP response
depends on which scenarios ran before it. The scenario first passed alone and failed in sequence,
reading a zero cached before its fixture existed.

## Not applicable

`validation` (no body), `notfound`, `conflict`, `round-trip` (a read), `list` in the pagination
sense — the tree's length is the registry's, not a page. `forbidden` does not apply: any
authenticated admin may read their own sidebar, which is the same decision as `GET /admin/me`.

Ordering, ETag revalidation, fail-soft badge resolution and preference round-trips are **already
covered** by `test/integration/admin-navigation.test.ts` and are referenced rather than duplicated.

| #   | Given / When                                                                       | Then                                                                                                                                  | Class  |
| --- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| S1  | 🔴 three narrow roles, each against its own capability list                        | nothing offered that the list does not grant, and nothing hidden that it does                                                         | happy  |
| S4  | 🔴 three pending documents across two organisations                                | `cases.open` says 1 and `cases.pending_docs` says 3 — an exempted instance-wide count (#806)                                          | pii    |
| S5  | the sidebar for an admin holding `cases:manage`                                    | the item is present and carries a numeric badge at all                                                                                | happy  |
| S6  | 🔴 an operator of one organisation, every capability                               | `readOnly` and `creatable` agree with what each item's own routes answer (`instance-writes.test.ts`)                                  | happy  |
| S7  | 🔴 the helpdesk: `helpdesk:configure` alone, `work` alone, both                    | the settings item alone, the desk alone, both; its label per language (`helpdesk/navigation.test.ts`, #183)                           | happy  |
| S3  | no cookie, then a garbage token                                                    | 401 both times                                                                                                                        | unauth |
| S8  | an operator with `stocktake_review:manage` alone; then one with `stocktake:manage` | commerce holds `commerce.stocktakes` alone, not creatable, and its list answers 200; then the inventory and the stocktakes, creatable | happy  |
