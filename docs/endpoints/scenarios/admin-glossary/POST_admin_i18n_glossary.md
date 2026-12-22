---
id: POST /admin/i18n/glossary/
auth: admin
feature: "—"
test: test/endpoint/admin/glossary.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "🔴 Every glossary write advances the organisation's revision, which is what makes its translation memory stale — the cost of one term is the re-purchase of everything the memory would have served."
---

# POST /admin/i18n/glossary/ — scenarios

- **Auth:** admin (`content.*.edit` ← `content:manage`)
- **Test:** `test/endpoint/admin/glossary.test.ts`

## 🔴 What a glossary write actually costs

Adding a term does two things. It writes a row — and it increments
`organization.glossaryRevision`, in the same transaction. That counter is the translation memory's
staleness key: T61.1 stamps every approved unit with the revision it was approved under, and its
lookup refuses units older than the current one. So **one term costs the organisation its entire
translation memory**, and the next bulk translation re-buys from a vendor everything the memory would
have served for nothing.

That is the intended design, and it is the right trade: a memory that outvoted the glossary would
keep publishing the brand spelling somebody just corrected. But it makes the revision the most
expensive integer on this surface, and it is why every scenario here that changes anything also
asserts what happened to it — before and after, on the acting organisation, and **not** on any other.

A write must also not advance somebody else's counter. The bump is keyed to the acting organisation,
so tenant B adding a term cannot invalidate tenant A's memory. S9 asserts that directly; it would be
a cross-tenant cost, and the kind that shows up as "translation got expensive this month" rather than
as an error.

## Two bounds on one field, and the only place the inner one speaks

`term` is bounded twice: `maxLength: 200` in the schema and `MAX_TERM_LENGTH` in `validTerm`. The
schema answers first, so a 201-character term is `REQUEST_VALIDATION` and the service's
`glossary.term_invalid` is unreachable that way.

There is exactly one input that reaches the inner guard: **a term of only whitespace.** `" "` passes
`minLength: 1` — it is one character — and `validTerm` trims it to nothing and refuses with
`BAD_REQUEST`. S5 asserts both answers and their different codes, because that pair is the only proof
the domain guard is alive at all; if it were deleted, every test that fed it a 201-character term
would still pass.

The same trim is why `"  Quarkino  "` comes back as `"Quarkino"`: the stored value is the trimmed one,
so the round-trip is not the echo of what was sent, and a client that pads its input will not find its
own string in the list.

## `targets` is normalised, not validated

`normalisedTargets` drops any target that is empty or whitespace after trimming. So
`{ fa: "   " }` is accepted with a 201 and stored as `{}` — which means "keep the term unchanged in
every locale", a different instruction from the one the caller sent. It is deliberate (a blank cell in
an imported file must not fix a term to a blank string) and it is silent; S6 pins it so the silence is
at least recorded.

## Case is part of a brand

The unique constraint is `(organizationId, term)` and the matcher is case-sensitive, so `Quark` and
`quark` are two different protected terms and both can exist. A future "helpful" case-insensitive
dedupe would merge a brand with a common noun and start rewriting prose; S7 pins the current answer.

## Scenarios

| #   | Given / When                                                      | Then                                                                                                                            | Class      |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | `{ term: "Quarkino", targets: { fa: "کوارکینو" } }`               | 201; the row reads back through the list with both values, and the revision advanced by exactly 1                               | happy      |
| S2  | `{ term: "Merino" }` with no targets                              | 201 with `targets: {}` — a do-not-translate term, the second shape of success                                                   | happy      |
| S3  | A term that already exists in this organisation                   | 409 `glossary.term_exists`, **and the revision did not move** — a refused write costs nothing                                   | conflict   |
| S4  | `{}`; `{ term: "x", extra: 1 }`; a 201-character term             | 400 `REQUEST_VALIDATION` each, `details.fields` naming the field                                                                | validation |
| S5  | `{ term: " " }`                                                   | 400 — but `BAD_REQUEST` from `validTerm`, not `REQUEST_VALIDATION`: the only input that reaches the inner bound                 | validation |
| S6  | `{ term: "Aria", targets: { fa: "   ", en: "Aria" } }`            | 201 with `targets: { en: "Aria" }` — a blank target is dropped, silently, by design                                             | validation |
| S7  | `Quark`, then `quark`                                             | 201 both times: case is part of the brand, and the pair coexists                                                                | edge       |
| S8  | `{ term: "  Quarkino  " }`                                        | 201 whose stored and listed term is `"Quarkino"` — the round trip is the trimmed value, not the echo                            | round-trip |
| S9  | The same term posted in two organisations, with different targets | 201 both times; each organisation lists only its own, and the **second write left the first organisation's revision untouched** | ownership  |
| S10 | No cookie; a garbage token; a signed-in customer                  | 401, 401, 403 — the gate is `onRequest`, so no `details.fields` leaks from a refused body                                       | unauth     |
| S11 | An admin whose role does not hold `content:manage`                | 403, and no row written                                                                                                         | forbidden  |
| S12 | A successful 201 body                                             | No `organizationId`, no actor, no revision — four fields only, and the absence is held by two layers                            | pii        |

**Not applicable.** `notfound` — nothing is addressed by id. `list` — not a collection endpoint.
`locale` — the response carries no translatable text of its own; a Persian _value_ is S1's business.
`feature-gate`, `ratelimit` — none declared; a glossary write reaches no provider and is not metered.

## The operator this AC cannot build

T30.166 AC 3 asks for the read/write split to be proved "by building both operators". The second one
does not exist: every `content.*` permission comes from the single capability `content:manage`, whose
action set is every action, so no role holds `content.*.view` without `content.*.edit` (**#981**).
The bundle therefore asserts what is expressible — the holder passes, the non-holder is refused on all
five endpoints — plus a tripwire that fails the day the separation becomes real, which is the day
somebody has to decide whether a read-only content role may edit the glossary.

## Targets name enabled locales, and every write is audited (F-319, F-320)

A target's language must be one of the instance's enabled locales: `{ targets: { farsi: … } }` is a
**422** naming `targets.farsi` (key `glossary.target_locale_not_enabled`), nothing is stored and the
revision does not move. The same holds for the update (`targets.<code>`) and the import
(`rows.<n>.targets.<code>`).

Each write that changes something also writes an audit row (`glossary_term.create`, `.update`,
`.delete`, `.import`) whose metadata carries `glossaryRevisionFrom`, `glossaryRevisionTo` and
`memoryUnitsStale`, the number of approved memory units the new revision stops serving.
