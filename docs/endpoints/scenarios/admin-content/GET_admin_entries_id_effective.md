---
id: GET /admin/entries/{id}/effective
auth: admin
feature: "—"
test: test/endpoint/admin/entries.test.ts
dependsOn:
  - GET /admin/entries/{id}
  - PATCH /admin/content-types/{id}
settings: []
i18n: error messages only
notes: "Three objects — own, inherited, effective — so the editor can show WHERE a value came from without recomputing the merge."
---

# GET /admin/entries/{id}/effective — scenarios

- **Auth:** admin · **Permission:** `content.*.view`
- **Depends on:** `GET /admin/entries/{id}`, `PATCH /admin/content-types/{id}`
- **Test:** `test/endpoint/admin/entries.test.ts`

## The endpoint exists so one screen never has to do the merge itself

The response is three objects, not one:

```json
{ "own": { "score": 5 }, "inherited": {}, "effective": { "score": 5 } }
```

`effective` is what the entry actually resolves to; `own` is what this entry stores; `inherited` is
what a parent supplied through the type's `config.inheritsFrom` (M14). A client given only
`effective` could render the page but could not tell an editor _why_ a field is filled in, or which
fields will change if the parent changes — and that is the whole reason a separate endpoint exists
rather than an extra key on `GET /{id}`.

So the scenario that matters is the one where the three differ. With no inheritance configured they
are trivially `own === effective` and `inherited` empty, and a test that only ever sees that case
would pass against an implementation that returns `own` three times. S2 sets up the inheritance and
asserts the value appears in `inherited` and `effective` but **not** in `own`, which is the assertion
that can tell the two implementations apart.

`config.inheritsFrom.fieldKey` must name a REFERENCE field of the type — enforced by
`assertRelationConfigRefs` on `PATCH /admin/content-types/{id}`, which is why this document depends on
that endpoint.

## Lenses

- **ui** — the lens this endpoint was built for; its claim is the prose above and it survives whole.
- **operator** — claimed an editor should see which values are theirs before overwriting a parent's.
  That is S2.
- **customer / super-admin / ux** — dismissed. Admin-only, no user object, no tenant column of its own.

| #   | Given / When                                         | Then                                                                        | Class     |
| --- | ---------------------------------------------------- | --------------------------------------------------------------------------- | --------- |
| S1  | an entry of a type with no inheritance configured    | 200; `own` equals `effective`, `inherited` is empty                         | happy     |
| S2  | 🔴 an entry inheriting a value from a parent         | the value is in `inherited` and `effective` and **absent from `own`**       | happy     |
| S3  | an entry that overrides an inherited value           | its own value wins in `effective`, and `inherited` still shows the parent's | happy     |
| S4  | an id that does not exist; then a soft-deleted entry | 404 `NOT_FOUND` both times, never a 500                                     | notfound  |
| S5  | no cookie; then a garbage token                      | 401 both times                                                              | unauth    |
| S6  | an admin holding `media:manage`; then a customer     | 403 both times                                                              | forbidden |
| S7  | any successful read                                  | no credential material at any depth                                         | pii       |

**Not applicable:** `round-trip` (read-only), `validation` (path id only, covered by S4), `conflict`,
`list`, `ownership` (org-scoped, covered by `entry-scope.test.ts`), `feature-gate` (unflagged),
`locale` (values are the entry's own), `ratelimit` (admin default only).

## What the caller may not read or open (F-047)

The breakdown is computed as the caller, not as the system. A parent the caller may not open (restricted to roles they lack, or in another organisation) is not walked: `inherited` is `{}` and nothing of it reaches `effective`. A field the caller may not read is removed from `own`, `inherited` and `effective` alike, whichever entry of the chain it came from, because the three views would otherwise hand back what the entry read withholds.
