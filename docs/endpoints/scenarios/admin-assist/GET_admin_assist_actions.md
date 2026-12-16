---
id: GET /admin/assist/actions
auth: admin
feature: "—"
test: test/endpoint/admin/assist-actions.test.ts
dependsOn:
  - POST /admin/assist/actions/{action}/run
i18n: n/a
notes: "A closed vocabulary declared in code, filtered per action. The reviewed prompts are never served. 🔴 #1001 — an operator holding only `media:manage` is refused by the route's `content.*.view` hook and never sees the two actions written for them."
---

# GET /admin/assist/actions — scenarios

- **Auth:** admin · **Permission:** `content.*.view` · **Feature:** none
- **Test:** `test/endpoint/admin/assist-actions.test.ts`

## The shape of the set is the design

Three endpoints and a vocabulary: list what exists, run one by key, accept what it said. There is
deliberately no fourth that takes prompt text, and this endpoint is the half of that design an
operator sees — a **closed catalogue** rather than a box to type into.

So the interesting property is not what it returns. It is what it **withholds**. Each action carries
a reviewed prompt, an input allow-list, a context list and a character bound, and none of them is
served. The reason is written in the route: _"a prompt is the action's behaviour, and one an operator
could read is one they would ask to edit."_ The moment it is editable it stops being reviewed, and
the review is the control.

`describeAction` is the whole boundary — seven keys out of a definition that has eleven — which is
why the withholding scenario asserts over the serialised body rather than key by key. The response
schema declares its properties, so Fastify strips an addition today; a mapper is what would leak one
tomorrow.

## 🔴 Which layer actually holds the prompt back — measured, not assumed

Sabotaging `describeAction` to return `instructions` alongside the seven declared keys left the
withholding scenario **green**. `assistActionsResponseSchema` declares its properties, so
fast-json-stringify serialises only those and the extra key never reached the wire. Adding
`instructions` to the schema _as well_ turned it red.

So the guard is the **response schema**, and the mapper is a second line behind it. That is worth
writing down in both directions:

- a change to `describeAction` alone cannot leak a prompt, which is reassuring and is not what a
  reader of that function would assume;
- a change to the schema alone cannot either, because the mapper does not produce the value — the
  two have to fail together, which is the property that makes this safe.

The scenario asserts over the serialised body precisely so it is measuring the wire rather than the
mapper's return value. What it does **not** prove on its own is that the mapper is careful, and
nothing should be read into its greenness about that.

## The filter is per action, and it is the second half of a gate it cannot see

Every action declares its own capability: `content:manage` for the four editorial ones,
`media:manage` for `propose_alt_text` and `describe_image`. This endpoint filters the catalogue by
that declaration, so two operators with different rights see different lists — which is the scenario
the `happy` class needs, and better than one golden case.

What the filter cannot see is the route's own `onRequest` hook, and that is #1001.

## 🔴 #1001 — the people the media actions were written for cannot get here

The hook is `content.*.view`. An operator holding only `media:manage` is refused before the filter
runs, with _"You do not have permission to access this area."_ They never learn that two actions
exist for exactly their right.

Measured:

| Caller                | Answer                                         |
| --------------------- | ---------------------------------------------- |
| super admin           | 200, all six                                   |
| `content:manage` only | 200, four — the two media actions filtered out |
| `media:manage` only   | **403**                                        |
| both                  | 200, all six                                   |

The per-action filter can only ever subtract from the blanket gate. An action declaring a capability
`content.*.view` does not imply is invisible by construction.

## Considered and dismissed: the catalogue does not check the kill switch

`content_automation` is checked inside `invokeProvider`, so with automation switched off this
endpoint still lists six actions and every run answers 400. A panel would render six buttons that
all fail.

Dismissed rather than filed: the catalogue is a vocabulary, the switch is an instance state, and
folding one into the other would make "which actions exist" depend on configuration — which is the
thing a closed set exists to avoid. The right fix, if anybody wants one, is a field on the response
saying the surface is disabled, not an empty list. Recorded here so the next reader does not
re-derive it.

## Scenarios

| #   | Given / When                                   | Then                                                                             | Class       |
| --- | ---------------------------------------------- | -------------------------------------------------------------------------------- | ----------- |
| 1   | A super admin                                  | 200 with every declared action, in registry order                                | `happy`     |
| 2   | An operator holding only `content:manage`      | 200 with a strictly smaller set — neither media action                           | `happy`     |
| 3   | 🔴 The whole serialised body                   | contains no prompt text, no `inputFields`, no `maxInputChars`, no `instructions` | `pii`       |
| 4   | No cookie, then a garbage token                | 401 both times                                                                   | `unauth`    |
| 5   | An admin holding every capability but this one | 403 `FORBIDDEN`                                                                  | `forbidden` |
| 6   | 🔴 An operator holding only `media:manage`     | **should** see the two media actions; today 403 — `skip`, #1001                  | `forbidden` |
| 7   | The response body                              | carries no credential material                                                   | `pii`       |

**Not applicable.** `validation` — no body, no query, no path parameter. `notfound` — nothing is
addressed by id. `round-trip` — a read. `conflict`, `ownership` — the catalogue is the instance's,
not a row anybody owns. `list` — it is a **vocabulary, not a page**, and
`test/endpoint/_meta/list-pagination-contract.test.ts` carries that exemption with its reason;
note the reason there still says "a code-declared vocabulary of five" and there have been six since
M61 T61.8 added `describe_image`. `locale` — the labels are English in code today. `feature-gate` —
see the dismissal above. `ratelimit` — the admin read tier applies, proved for every route at once
in `test/endpoint/_meta/rate-limit-policy.test.ts`.
