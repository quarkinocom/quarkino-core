---
id: PATCH /admin/spec-forms/{id}/groups/reorder
auth: admin
feature: "—"
test: test/endpoint/admin/spec-groups-and-keys.test.ts
dependsOn:
  - POST /admin/spec-forms/{id}/groups
settings: []
i18n: n/a
notes: "Total since #975: the request must be a permutation of the form's groups, checked inside the transaction that renumbers (#903). The route is declared before /:id/groups, which is what keeps 'reorder' from being read as a group id."
---

# PATCH /admin/spec-forms/{id}/groups/reorder — scenarios

- **Auth:** admin · **Permission:** `specs.edit`
- **Depends on:** `POST /admin/spec-forms/{id}/groups`
- **Test:** `test/endpoint/admin/spec-groups-and-keys.test.ts`

## A literal segment competing with a parameter

`/:id/groups/reorder` and `/:id/groups/:groupId` are the same shape to anything that reads segments
positionally, and a PATCH to the first landing on the second would not announce itself: it would
arrive at the group update handler with `groupId: "reorder"` and 404, which reads exactly like a
missing group.

The two are told apart by their **bodies**, so that is what S8 asserts. `updateGroupBodySchema` sets
`additionalProperties: false` and does not declare `orderedIds`, and `reorderBodySchema` requires it
and declares nothing else. Sending `{"name":"x"}` to this URL is therefore a 400 naming `orderedIds`
if and only if the reorder route is the one in force — and S1's success is the same proof from the
other side, since a shadowed route would have refused `orderedIds` as undeclared.

## The guard is membership, and the bug is that membership is all it is

```ts
const owned = new Set(detail?.groups.map((g) => g.id));
if (orderedIds.some((id) => !owned.has(id))) {
  throw new BadRequestError({ messageKey: "spec.all_ids_must_be_groups_of" });
}
await reorderGroups(formId, orderedIds);
```

Every id must belong to this form — a group of another form is a `400 BAD_REQUEST` with nothing
written, which is S5 and is the half that works. What is never checked is that the ids are a
**permutation**: that they cover the form's groups exactly once each.

```
G1:0  G2:1  G3:2        →  PATCH {"orderedIds":[G1,G2]}   → 200
G3:0  G1:0  G2:1        ←  G3 keeps the 0 it already had, and now shares it with G1
                           PATCH {"orderedIds":[G1,G1,G2]} → 200 as well
```

`reorderGroups` maps the array to `updateMany({ data: { sortOrder: index } })` inside a
`$transaction`, so the writes were atomic with each other — the array's own positions applied together
or not at all. **Atomic is not the same as complete.** Nothing outside the array was renumbered, so a
partial list was a silent collision and the resulting order was whatever the database returned for a
tie. That was **#903**.

Both rows are 400 now. The check is `assertPermutation` (`src/utils/ordering.ts`, #975), shared with
five other reorder surfaces, taken inside the transaction that renumbers against a sibling set read
there — not in the service a statement earlier, against a set another request could have grown.

🔴 The counterpart this document used to name as the model —
`src/repositories/content/entry-block.repository.ts` — compares set **sizes** and membership, which
accepts `[a,a,b,c]` over `{a,b,c}`: the duplicate collapses in the Set and the sizes still agree.
Copying it would have brought the duplicate case along. The third condition
(`want.size === requested.length`) is what the shared guard adds, and it is what S7 exercises.

## AC3, in the half that does hold

The criterion asks that the reorder be atomic within its parent and that the public spec sheet render
in the new order with its ETag changed. Both are true and both are asserted from outside the admin
API — the sheet's group order and the ETag header before and after, measured on a published entry:

The ETag is worth its own row because it is the thing a CDN believes. A reorder that changed the body
and not the header would serve the old order until the TTL expired, and the response would look
perfectly correct to anyone testing without a cache in front of it. The test asserts the two headers
differ rather than pinning either value — the digest is over the payload and a pinned hash would be a
second source for something the payload already decides.

## Not applicable

- **conflict** — a repeated identical reorder is the same state.
- **ownership**, **feature-gate**, **ratelimit**, **list**, **locale** — no per-actor scoping, no flag,
  no limiter, no collection, no locale.
- **pii** — the body is the form detail; asserted anyway, since it is the one reorder that returns a
  whole tree.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                  | Class                  |
| --- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| S1  | Three groups, sent reversed                                                                                | 200; `sortOrder` is 0,1,2 in the new order and the detail lists them so                                                                               | `happy` · `round-trip` |
| S2  | 🔴 The public sheet of a published entry afterwards                                                        | the groups render in the new order **and** the ETag differs from before (AC3)                                                                         | `round-trip`           |
| S3  | The full set sent in its existing order                                                                    | 200 and nothing moves                                                                                                                                 | `happy`                |
| S4  | `orderedIds: []`; then an undeclared property                                                              | 400 `REQUEST_VALIDATION` with `details.fields.orderedIds`; nothing moves                                                                              | `validation`           |
| S5  | 🔴 A group of **another form** in the array (AC1)                                                          | 400 `BAD_REQUEST` "All ids must be groups of this form."; **no** group of either form moved                                                           | `validation`           |
| S6  | A subset of a three-group form                                                                             | 400; the three positions are still distinct afterwards (#903)                                                                                         | `round-trip`           |
| S7  | The same id twice                                                                                          | 400 — the row a size-plus-membership guard accepts (#903)                                                                                             | `validation`           |
| S8  | 🔴 `{"name":"x"}` sent to this URL                                                                         | 400 naming `orderedIds` — the reorder route holds the path, not the group update                                                                      | `validation`           |
| S9  | A form id that names nothing                                                                               | 404 in the envelope, not 500                                                                                                                          | `notfound`             |
| S10 | No cookie, then a garbage token                                                                            | 401 both; the order unchanged                                                                                                                         | `unauth`               |
| S11 | An admin holding `media:manage` only                                                                       | 403; the order unchanged                                                                                                                              | `forbidden`            |
| S12 | The 200 body                                                                                               | the form detail, carrying no `passwordHash`, token or e-mail                                                                                          | `pii`                  |
| S13 | An operator of another organisation (a tenant) who holds the permission, writing a spec form, group or key | 403 `FORBIDDEN`, key `spec.forms_are_the_instances`; every row is unchanged. Acting in the root, or holding the permission with `:all_orgs`, succeeds | `forbidden`            |
