---
id: POST /admin/assist/actions/{action}/accept
auth: admin
feature: "—"
test: test/endpoint/admin/assist-actions.test.ts
dependsOn:
  - POST /admin/assist/actions/{action}/run
  - PATCH /admin/entries/{id}
i18n: n/a
notes: "An ordinary validated write, marked machine-assisted and audited as an acceptance. `propose_seo` writes the `seo` column and `suggest_terms` assigns terms; an empty value is accepted for alt text only (decorative)."
---

# POST /admin/assist/actions/{action}/accept — scenarios

- **Auth:** admin · **Permission:** the action's own capability, and only that (a published entry also asks for `content.*.publish`) · **Feature:** none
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

**Nothing here publishes, and nothing here is public (#258).** A draft stays a draft. A published entry
goes back to one in the same write that puts the answer in it, as a forced translation takes its sister
back: the row that serves the site never holds words no person has published, D45.1's guard decides what
leaves the draft, and the review queue lists it. The answer says so (`unpublished: true`). A refused
answer leaves the page up. For `suggest_terms` the page goes right after the terms are assigned; the
names are an editor's own terms, never the model's text.

## Where each action writes

`acceptSuggestion` writes `data[action.outputField]` for `description`, `excerpt` and `alt`. Two
actions have a different destination, and #1000 gave each its own validated path:

- `propose_seo` merges `metaTitle` (first line) and `metaDescription` (the rest) into the `seo`
  **column**, keeping what else the object carries (`ogImage`).
- `suggest_terms` resolves the names to existing terms and **adds** them to the entry's assignment;
  a name that matches nothing refuses the whole acceptance (400 `assist.suggested_term_unknown`)
  and writes none.

## Decorative is an empty answer (F-314)

The vision action's prompt tells the model to return an empty string for a purely decorative image,
so an empty `value` is a real answer. It is accepted for the alt-text actions and written as an
empty field. Any other action refuses an empty `value` with 422, `details.fields.value` =
`assist.value_required`; `suggestion` may be empty for the same reason.

## The validation scenario, and the trap it fell into first

The first version of scenario 3 sent 200,000 characters and went red. It was measuring
`assistAcceptBodySchema`'s own `maxLength: 20000` — a **400** that reads exactly like the **422** it
was supposed to prove, and that would have stayed green with entry validation removed altogether.

The bound has to belong to the **field**. `description` carries `maxLength: 400` in the fixture and
the refused value is 500 characters: inside the wire schema, outside the field. The scenario asserts
both directions — the 422, and that a 300-character value still writes — because "the endpoint
refuses this" is also true of an endpoint that refuses everything.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                                             | Class        |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | 🔴 A value accepted for `draft_description`                      | 200, the value on the entry, and an `EntryFieldOrigin` row with `origin: MACHINE` and `providerKey: assist`                      | `round-trip` |
| 2   | 🔴 The entry's status and `publishedAt` afterwards               | unchanged — nothing on this path publishes                                                                                       | `round-trip` |
| 3   | 🔴 A 500-character value into a field bounded at 400             | 422 `VALIDATION_FAILED`; the field keeps its old value, and a 300-character value still writes                                   | `validation` |
| 4   | A body with no `value`, or an undeclared property                | 400 `REQUEST_VALIDATION` naming the field                                                                                        | `validation` |
| 4b  | An empty `value` for `draft_description`, then for an alt action | 422 naming `value` (`assist.value_required`); then 200, the alt field written empty (decorative)                                 | `validation` |
| 5   | An action key nobody declared, then an entry id nothing has      | 404 both times                                                                                                                   | `notfound`   |
| 6   | No cookie, then a garbage token                                  | 401 both times                                                                                                                   | `unauth`     |
| 7   | An admin holding every capability but this one                   | 403 `FORBIDDEN`                                                                                                                  | `forbidden`  |
| 8   | 🔴 An accepted `propose_seo` value                               | reaches the `seo` column, merged with what it held                                                                               | `round-trip` |
| 9   | 🔴 An accepted `suggest_terms` value                             | becomes `EntryTerm` rows, added to the assignment                                                                                | `round-trip` |
| 2b  | 🔴 A value accepted on a published entry (#258)                  | 200, `unpublished: true`; the public read is 404 and never held the text; it is in the review queue; a person's publish shows it | `round-trip` |
| 2d  | 🔒 A published entry, by an operator without `content.*.publish` | 403 `assist.published_needs_publish`, nothing written, the page stays up; the same operator on a draft is not refused            | `forbidden`  |
| 2c  | A refused value on a published entry                             | 422 or 400; the page stays up                                                                                                    | `validation` |
| 10  | The response body                                                | carries no credential material                                                                                                   | `pii`        |

**Already covered elsewhere:** the verdict derived from `usageId` + `suggestion` — accepted versus
edited, and only the measure stored — is `test/integration/suggestion-quality.test.ts`; the
cross-organisation refusal is `test/integration/assist-actions.test.ts`. The ownership axis is the
same `findEntryInOrganization` call the run uses, asserted there.

**Not applicable.** `conflict` — accepting twice is two ordinary writes, last one wins, which is what
an editor changing their mind looks like. `list` — not a collection. `feature-gate` — accepting
reaches no vendor, so `content_automation` deliberately does not gate it: a suggestion already paid
for should still be usable after the switch goes off. `locale` — the value is the editor's, in
whatever language they chose. `ratelimit` — the ordinary admin write tier; this call spends nothing.
