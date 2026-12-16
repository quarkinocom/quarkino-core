---
id: POST /admin/assist/actions/{action}/accept
auth: admin
feature: "—"
test: test/endpoint/admin/assist-actions.test.ts
dependsOn:
  - POST /admin/assist/actions/{action}/run
  - PATCH /admin/entries/{id}
i18n: n/a
notes: "An ordinary validated write, marked machine-assisted and audited as an acceptance. 🔴 #1000 — two of the six actions write into `entry.data` under a name that is not a data field, so an accepted SEO string never reaches the seo column and an accepted term never becomes a term."
---

# POST /admin/assist/actions/{action}/accept — scenarios

- **Auth:** admin · **Permission:** `content.*.edit` **plus the action's own** · **Feature:** none
- **Depends on:** `POST /admin/assist/actions/{action}/run`, `PATCH /admin/entries/{id}`
- **Test:** `test/endpoint/admin/assist-actions.test.ts`

## The value is the editor's, and that is the point of the separate endpoint

The run endpoint writes nothing. This one writes, and what it writes is **the value in this request**
— not the suggestion the run produced. The editor may rewrite it entirely before accepting, and
frequently should.

That makes the endpoint an ordinary entry write with two additions, and the additions are the
interesting part:

**It goes through `updateEntryForAdmin`.** A model's output is validated exactly as a typed one is.
An action that wrote around validation would be a way to put a value into a field everything
downstream trusts without it ever being checked — which is the same argument the translation job
makes for writing through `createTranslation` rather than into `entries.data`.

**It marks the field and audits the acceptance separately from the invocation.** _"A model proposed
this"_ and _"a person chose it"_ are different facts, and only the second makes anybody answerable.
The marking happens **after** the write, because the validated path clears the marker for a field it
sees change — correct for a person typing, and exactly wrong here.

The marker is `origin: "MACHINE"` with `providerKey: "assist"`, the same row shape a translated field
gets. A coverage surface can therefore tell an assist-accepted field from a hand-typed one, and tell
it from a translated one, which is why the scenario asserts both halves: a row with the right origin
and no provenance would pass on one of them.

**Nothing here publishes.** The entry's status is untouched on every path, and D45.1's guard stands
over the publish path regardless.

## 🔴 #1000 — two of the six actions have nowhere to land

`acceptSuggestion` writes `data[action.outputField] = value` for every action. That is right for
`description`, `excerpt` and `alt` — the catalog seed declares an `alt` text field, so the convention
is real.

It cannot work for `propose_seo` or `suggest_terms`. **`seo` is a column on `Entry`**, a JSON object
the storefront's meta tags read. **`terms` are `EntryTerm` rows**, written through
`PUT /admin/entries/{id}/terms`. Neither is a key in `data`.

Measured, on the ordinary content type:

```
POST …/propose_seo/accept    → 422 {"fields":{"seo":"Unknown field."}}
POST …/suggest_terms/accept  → 422 {"fields":{"terms":"Unknown field."}}
```

And on one where an operator has created text fields with those names to get past it:

```
POST …/propose_seo/accept    → 200   entry.data.seo set, entry.seo column still null
POST …/suggest_terms/accept  → 200   entry.data.terms set, EntryTerm rows: 0
```

So the accept either refuses, or succeeds into a place nothing reads. The run is billed on both
paths. `propose_seo`'s own prompt asks for _"the title, then the description"_ as two lines, so even
the shape of the answer is not a single field value.

Why it reads as working: `test/integration/assist-actions.test.ts` proves the accept path with
`draft_description`, whose output field is an ordinary data field — the one action for which the
mechanism is right is the one that is tested. The other five are never accepted anywhere.

## The validation scenario, and the trap it fell into first

The first version of scenario 3 sent 200,000 characters and went red. It was measuring
`assistAcceptBodySchema`'s own `maxLength: 20000` — a **400** that reads exactly like the **422** it
was supposed to prove, and that would have stayed green with entry validation removed altogether.

The bound has to belong to the **field**. `description` carries `maxLength: 400` in the fixture and
the refused value is 500 characters: inside the wire schema, outside the field. The scenario asserts
both directions — the 422, and that a 300-character value still writes — because "the endpoint
refuses this" is also true of an endpoint that refuses everything.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                        | Class        |
| --- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | 🔴 A value accepted for `draft_description`                      | 200, the value on the entry, and an `EntryFieldOrigin` row with `origin: MACHINE` and `providerKey: assist` | `round-trip` |
| 2   | 🔴 The entry's status and `publishedAt` afterwards               | unchanged — nothing on this path publishes                                                                  | `round-trip` |
| 3   | 🔴 A 500-character value into a field bounded at 400             | 422 `VALIDATION_FAILED`; the field keeps its old value, and a 300-character value still writes              | `validation` |
| 4   | A body with no `value`, an empty `value`, an undeclared property | 400 `REQUEST_VALIDATION` naming the field                                                                   | `validation` |
| 5   | An action key nobody declared, then an entry id nothing has      | 404 both times                                                                                              | `notfound`   |
| 6   | No cookie, then a garbage token                                  | 401 both times                                                                                              | `unauth`     |
| 7   | An admin holding every capability but this one                   | 403 `FORBIDDEN`                                                                                             | `forbidden`  |
| 8   | 🔴 An accepted `propose_seo` value                               | **should** reach the `seo` column; today 422, or `data.seo` — `skip`, #1000                                 | `round-trip` |
| 9   | 🔴 An accepted `suggest_terms` value                             | **should** become `EntryTerm` rows; today 422, or `data.terms` and zero rows — `skip`, #1000                | `round-trip` |
| 10  | The response body                                                | carries no credential material                                                                              | `pii`        |

**Already covered elsewhere:** the verdict derived from `usageId` + `suggestion` — accepted versus
edited, and only the measure stored — is `test/integration/suggestion-quality.test.ts`; the
cross-organisation refusal is `test/integration/assist-actions.test.ts`. The ownership axis is the
same `findEntryInOrganization` call the run uses, asserted there.

**Not applicable.** `conflict` — accepting twice is two ordinary writes, last one wins, which is what
an editor changing their mind looks like. `list` — not a collection. `feature-gate` — accepting
reaches no vendor, so `content_automation` deliberately does not gate it: a suggestion already paid
for should still be usable after the switch goes off. `locale` — the value is the editor's, in
whatever language they chose. `ratelimit` — the ordinary admin write tier; this call spends nothing.
