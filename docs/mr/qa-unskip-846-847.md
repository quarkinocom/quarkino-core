# Un-skip the three forms scenarios !162 fixed (#846, #847)

Three scenarios in `test/endpoint/admin/forms.test.ts` were written against behaviour that did not
exist yet and `skip`ped with a link to the issue asking for it. !162 is in `main`, so they are due.

| scenario                                                                                   | issue |
| ------------------------------------------------------------------------------------------ | ----- |
| `GET /admin/forms/{id}` S9 — another organisation's form is not found                      | #846  |
| `PATCH /admin/forms/{id}` S12 — another organisation's form cannot be edited               | #846  |
| `DELETE /admin/forms/{id}` S7 — a form with submissions is not deleted out from under them | #847  |

All three pass. **58 passed, 2 skipped (60)** in that file.

## They pass for the right reason, and that was measured rather than assumed

A scenario that has never run green before is exactly where a vacuous pass hides: it was written
against an imagined fix, and the real one may satisfy it by accident or not be exercised by it at all.
So each was reddened by breaking the fix it is named after.

| sabotage                                                          | reddened                                       |
| ----------------------------------------------------------------- | ---------------------------------------------- |
| `findFormByIdForOrg` loses its `whereForOrg("own_org", …)` clause | `GET` S9 **and** `PATCH` S12, and nothing else |
| the `submissions > 0` refusal in `deleteForm` is disabled         | `DELETE` S7, and nothing else                  |

Each anchor was asserted unique before patching and restored with `git checkout -- <path>`.

The titles now name the issue and the merge request that closed it, rather than instructing a reader
to unskip. A scenario that says _"unskip with the #846 fix"_ is stale the moment somebody does.

## What stays skipped

The other two in this file, and the five in `form-fields.test.ts`. Their blockers — #819, #821, #822,
#823, #848, #849 — are all still open.

The ten `// eslint-disable-next-line vitest/no-disabled-tests` comments were removed from `main` in
`f9f4185f`, because that rule has no plugin here and eslint was erroring on the comments themselves.
None is re-added.
