---
id: GET /admin/export-destinations/
auth: admin
feature: "—"
test: test/endpoint/admin/export-destinations.test.ts
dependsOn:
  - POST /admin/export-destinations/
settings: []
i18n: n/a
notes: "Unpaginated on purpose — the ceiling is the number of buckets one organisation delivers to, which is a handful."
---

# GET /admin/export-destinations/ — scenarios

- **Auth:** admin holding `settings:manage` · **Test:** `test/endpoint/admin/export-destinations.test.ts`

## Unpaginated, and that is a decision

#531's pagination contract is about lists whose size the **caller** does not control. This one is
bounded by how many buckets an organisation has chosen to deliver to, which is a handful — so a page
parameter would be ceremony around a list that has no second page.

## The empty set is the interesting case

`S9` reads the list before anything exists and expects `[]` rather than a 404 or an error. It then
reads it with two rows and asserts the **key set** of each, rather than the presence of a few fields:
a credential that arrived under a new name would satisfy a field-presence check and fails a key-set
comparison.

The credential assertions are the four-part ones described in
[`POST_admin_export-destinations.md`](./POST_admin_export-destinations.md) — the list is one of the
four responses they run over.

## Organisation isolation, with the row proved to exist

`S10` asserts another organisation's destination is absent from this one's list, and then asserts the
row **is there** in the database. Without the second half the scenario is equally consistent with the
fixture having failed to create it, which is the vacuity an absence claim invites.

| #   | Given / When                                    | Then                                                              | Class     |
| --- | ----------------------------------------------- | ----------------------------------------------------------------- | --------- |
| S9  | nothing configured, then two destinations       | `[]`, then two rows whose key set is exactly the nine safe fields | list      |
| S9  | the same two rows                               | no credential in value or in shape                                | pii       |
| S10 | a destination belonging to another organisation | absent here, and present in the table                             | contract  |
| S18 | no credential                                   | 401                                                               | unauth    |
| S19 | an operator holding `content:manage`            | 403                                                               | forbidden |

**Not applicable:** `notfound` — the list addresses no id and an empty organisation is an empty list.
`validation` — no body and no querystring. `conflict`, `round-trip` — read-only. `locale`,
`ratelimit`, `ownership` as for the create.

**Perf:** pending — the coordinator benches per area after merge.
