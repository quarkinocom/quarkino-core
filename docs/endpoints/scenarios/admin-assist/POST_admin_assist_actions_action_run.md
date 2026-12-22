---
id: POST /admin/assist/actions/{action}/run
auth: admin
feature: content_automation
test: test/endpoint/admin/assist-actions.test.ts
dependsOn:
  - GET /admin/assist/actions
  - GET /admin/entries/{id}
settings:
  - automation_actor_calls_per_hour
i18n: per-locale
notes: "The egress endpoint: what leaves the instance to a vendor. Asserted on the payload the vendor received, never on the 200. The per-action capability is the only gate, so a media operator reaches the two media actions."
---

# POST /admin/assist/actions/{action}/run — scenarios

- **Auth:** admin · **Permission:** the action's own capability, and only that · **Feature:** `content_automation`
- **Depends on:** `GET /admin/assist/actions`, `GET /admin/entries/{id}`
- **Settings:** `automation_actor_calls_per_hour`
- **Test:** `test/endpoint/admin/assist-actions.test.ts`

## The scenario class here is EGRESS, and nothing else in this suite shares it

Every other endpoint in the programme is judged by what it returns or what it writes. This one is
judged by **what left the building**. A 200 says an answer came back; it says nothing about what was
sent to get it, and the thing that can go wrong — a customer's address, an internal remark, a
credential-looking string reaching a vendor — is invisible from the response.

So the assertions are made on the payload a fake adapter received, against an entry deliberately
stuffed with recognisable values the action did not ask for. Reading the code would not do: the
question is not whether the builder looks correct, it is whether this request sent that string.

## The boundary is an allow-list, and the distinction is the whole task

`buildAssistInput` loops over the **action's declaration**, never over the entry. That is what makes
the rule structural rather than a filter somebody could invert: a field added to a content type next
year is invisible to every action until a person names it.

The alternative — read the entry and redact — fails in the opposite direction, and only one of the
two failures is recoverable. An allow-list that forgets a field sends **less** than intended. A
redaction pass that forgets one sends a secret.

Three rules, all enforced in code rather than by review, and all already proved at the unit level in
`test/unit/assist-registry.test.ts`: the declared list only; never a `never_send` field, because the
translatability declaration is a property of the field and one declaration serves both boundaries;
and never a column `personal-data.ts` reaches a person through, checked **at boot** and failing
closed on an unclassified model.

This file does not restate those. It asserts the wire-level consequence once — the payload of a real
request, and that the response's `sentFields` agrees with it — because the response is the operator's
view of the boundary and a view assembled separately from the payload can drift from it.

## What the response is for

`sentFields`, `omitted` and `truncated` exist so an operator can **see** the boundary rather than
take it on trust, and `omitted` carries a reason per key: `never_declared`, `never_send`, `empty`.
That is also what makes an assertion about the payload readable, and what an operator reads when an
action produced nothing useful because the entry was thin.

`usageId` is the ledger row this run wrote — the landing place for a later accept or discard verdict,
and null when the ledger write itself failed, because the suggestion still stands.

## The refusals, and the order they happen in

An unknown action key is a **404 before the capability check**, deliberately: the capability of an
action that does not exist is not a question. An entry the operator cannot read — another
organisation, or restricted to roles they lack — is a **404, and the vendor is never called**, which
is the half that matters and the half a status-code assertion alone would miss.

`content_automation` off is a **400** and a refusal row on the ledger; past the per-actor allowance is
a **429** and a refusal row. A refusal is as much a fact about the month as a spend.

## The per-action capability is the only gate

The route has no blanket `onRequest` permission (#1001 removed `content.*.edit`). Each action
declares its own capability, and the handler resolves the action, 404s an unknown key and then
refuses a capability the action declares: `content:manage` for the four editorial actions,
`media:manage` for `propose_alt_text` and `describe_image`. An operator holding only `media:manage`
reaches the media actions, and a `content:manage` operator running one of them gets the per-action
403, which is the behaviour the bundle's AC 9 describes.

A model provider that fails is an answer, not a crash: **502 `BAD_GATEWAY`**, key
`automation.provider_failed`, with `details.errorClass` and never the vendor's own words.

## Scenarios

| #   | Given / When                                                            | Then                                                                                                                     | Class          |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------- |
| 1   | `draft_description` on a populated entry                                | 200 with the action's suggestions                                                                                        | `happy`        |
| 2   | `summarise_excerpt` on the same entry                                   | 200, and a different `outputField`                                                                                       | `happy`        |
| 3   | 🔴 The payload the vendor received                                      | exactly the declared fields; no body, no internal note, no customer address — asserted over the whole serialised payload | `round-trip`   |
| 4   | 🔴 `sentFields` and `omitted` against that payload                      | `sentFields` equals the payload's keys; a field the type does not have is `never_declared`                               | `round-trip`   |
| 5   | 🔴 A row-count snapshot of every table an action could reach            | unchanged after a 200                                                                                                    | `round-trip`   |
| 6   | 🔴 A body carrying `prompt`, then one carrying `instructions`           | 400 `REQUEST_VALIDATION` both times, and nothing is sent                                                                 | `validation`   |
| 7   | An `assetId` on a text action                                           | 400 — refusing beats guessing which action the caller meant                                                              | `validation`   |
| 8   | `describe_image` with no `assetId`                                      | 400                                                                                                                      | `validation`   |
| 9   | An action key nobody declared                                           | 404, before any capability question                                                                                      | `notfound`     |
| 10  | 🔴 An entry restricted to a role the operator lacks, then a missing id  | 404 both times, and the vendor is not called                                                                             | `ownership`    |
| 11  | 🔴 `propose_alt_text` from an operator who just ran `draft_description` | 403 — per action, not blanket                                                                                            | `forbidden`    |
| 12  | No cookie, then a garbage token                                         | 401 both times, nothing sent                                                                                             | `unauth`       |
| 13  | `content_automation` off                                                | 400 in the standard envelope, nothing sent                                                                               | `feature-gate` |
| 14  | A second call past `automation_actor_calls_per_hour` of 1               | 429 in the standard envelope                                                                                             | `ratelimit`    |
| 15  | The response body                                                       | carries no credential material                                                                                           | `pii`          |

**Already covered elsewhere, and deliberately not restated:** the kill switch and the rate limit's
_second_ half — one operator refused while another keeps working — are
`test/integration/assist-actions.test.ts`; the per-field truncation, the `never_send` drop and the
boot-time leak guard are `test/unit/assist-registry.test.ts`; the image action's private-asset
refusal, feature flag, byte cap and non-image refusal are
`test/integration/describe-image.test.ts`. Scenarios 13 and 14 assert the **envelope** those tests do
not, which is this file's job.

**Not applicable.** `conflict` — a read of a vendor, idempotent in the sense that running twice
produces two independent suggestions and two ledger rows, which is correct and is what
`maxSuggestions` is for. `list` — one invocation's answers, exempt in
`list-pagination-contract.test.ts` with its reason. `locale` — the target locale is the **entry's**,
never a parameter; the action's instructions carry it and `test/unit/assist-registry.test.ts` owns
the voice composition.
