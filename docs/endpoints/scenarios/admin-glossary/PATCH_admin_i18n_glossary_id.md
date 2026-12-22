---
id: PATCH /admin/i18n/glossary/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/glossary.test.ts
dependsOn:
  - POST /admin/i18n/glossary/
settings: []
i18n: n/a
notes: "An EMPTY patch advanced the revision — discarding the organisation's translation memory for a change nobody made (#985). It is a 400 now (#1058)."
---

# PATCH /admin/i18n/glossary/{id} — scenarios

- **Auth:** admin (`content.*.edit` ← `content:manage`)
- **Test:** `test/endpoint/admin/glossary.test.ts`

## Either field alone, which is why the body may be empty

`term` and `targets` are both optional: correcting a brand's spelling and correcting its Persian
target are separate acts, and requiring both would make each one overwrite the other's field with a
stale value. `additionalProperties: false` keeps the body to those two.

The cost of that shape was that `{}` validated, and `updateGlossaryTerm` updated with empty data and
advanced the revision in the same transaction (#985). The body declares `minProperties: 1` now, as
every PATCH body does (#1058), so `{}` never reaches it.

## 🔴 The no-op that discards the memory (#985)

The revision is the translation memory's staleness key — T61.1 stamps each approved unit with the
revision it was approved under and refuses older ones — so advancing it throws away the whole
organisation's memory, and the next bulk translation re-buys from a vendor everything the memory
would have served for nothing.

An empty PATCH therefore costs a tenant its memory for a change nobody made. The reachable path is
ordinary rather than adversarial: a panel PATCHing the form it rendered sends the unchanged fields, and
a Save button pressed with nothing edited is a normal operator act. **#985** carries the two possible
fixes (`minProperties: 1`, or comparing against the row already in hand before bumping); the second
also catches `PATCH { term: "<the same term>" }`, which the first does not.

#985 took the second, and kept `{}` as a 200 no-op (its AC5). **#1058 supersedes that half,
API-wide**: forty-three PATCH routes accepted `{}` and twelve refused it, and only the refusal can be
enforced on the published contract — a no-op that writes nothing has to be remembered in every
handler, which is how this one came to bump a counter. S3 asserts the 400 and, still, the revision
unmoved.

## `targets` is replaced, never merged

Sending `targets` replaces the whole map. An operator clearing a wrong German target sends the map
without `de`, and if this merged, the wrong target would survive a delete that looked successful. The
consequence is that a client editing one locale must send the others back, which is what the list read
is for.

## A rename can collide, and the update path answers it

Renaming a term onto one that already exists is a 409 — the update catches the unique violation, not
only the create. Worth asserting explicitly: the sibling field-set surface caught it on create and
answered 500 on update (#954, since closed), which was the same code shape one function apart. This
endpoint is the positive control that made that one a defect rather than a convention.

## Scenarios

| #   | Given / When                                                     | Then                                                                                                     | Class      |
| --- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | `{ term: "Quarkino Core" }` on a term with a Persian target      | 200 with the new term and the targets untouched; the revision advanced once; the list shows the new term | round-trip |
| S2  | `{ targets: { fa: … } }` on a term with `fa` and `en` targets    | 200 with only `fa` — the map is replaced, so a cleared locale is really gone                             | round-trip |
| S3  | `{}` — a body that asks for nothing                              | 400 `REQUEST_VALIDATION`, and the revision unmoved (#985, #1058)                                         | validation |
| S4  | A rename onto a term that already exists                         | 409, the revision unmoved, and the row still carrying its old term                                       | conflict   |
| S5  | An unknown key; a 201-character term; a whitespace-only term     | 400 `REQUEST_VALIDATION`, 400 `REQUEST_VALIDATION`, then 400 `BAD_REQUEST` from the domain bound         | validation |
| S6  | A made-up id, a malformed id, and another organisation's term id | 404 three times with the same code — and the foreign row is unchanged afterwards (AC 4)                  | ownership  |
| S7  | Any refused patch, watching the counter                          | The revision did not move: only a write that happened may cost the memory                                | round-trip |
| S8  | No cookie; a garbage token; a signed-in customer                 | 401, 401, 403, with no `details.fields`                                                                  | unauth     |
| S9  | An admin whose role does not hold `content:manage`               | 403, and the term keeps its value                                                                        | forbidden  |
| S10 | `{ targets: {} }` on a term with targets                         | 200 with `{}` — the term becomes do-not-translate; covered by the CRUD walk above rather than duplicated | round-trip |

**Not applicable.** `happy` beyond S1/S2 — there are only two fields to change and both have a row.
`list` — not a collection. `locale` — the response carries the operator's own strings, not translated
ones. `pii` — the four-field DTO carries no actor; the POST document holds that assertion for the
shared shape. `feature-gate`, `ratelimit` — none declared.
