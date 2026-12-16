---
id: GET /admin/i18n/translation-memory/
auth: admin
feature: "—"
test: test/endpoint/admin/translation-memory.test.ts
dependsOn: []
settings: []
i18n: n/a
notes: "The memory has NO write surface — two GETs and nothing else, because an endpoint that pasted units in would be a way to approve a thousand translations nobody read."
---

# GET /admin/i18n/translation-memory/ — scenarios

- **Auth:** admin (`content.*.view` ← `content:manage`)
- **Test:** `test/endpoint/admin/translation-memory.test.ts`

## What this endpoint is for

The translation memory holds **approved** units: a source string, the target a person accepted for it,
and the field kind it was accepted in. It is written only by an approval — a human editing a
machine-written field, or a review (T61.7) — and it is read to answer "have we already paid to
translate this sentence?"

This is the operator's window onto that asset. Newest change first (`updatedAt desc`, `id asc`), which
is the order that answers the question an operator actually has: _what has the memory learned lately?_
An alphabetical order would be right for a dictionary and wrong for a log of approvals.

## 🔴 There is no write surface, and that is a property worth testing

Two GETs, deliberately. A `POST` here would be a way to approve a thousand translations nobody read —
and a wrong unit is fixed the way it was made, by editing the field again so the new approval
overwrites the old. The scenario asserts the **router**: every write method on both paths is a 404.

That is an absence claim, so it can only be broken by _adding_ something. It is cheap, and it is the
only mechanical guard that a future "bulk import your glossary translations" feature would trip.

## AC 7: a tenant's phrasing is its own data

Which words an organisation chose for its content is language data about that business. The controller
passes `request.adminUser!.organization.id` and the service narrows with `whereForOrg("own_org", …)`;
there is no query key that widens it. The scenario builds an operator in **each** of two organisations —
a membership carrying the editor role plus the `x-organization` header — and gives them the same source
string with different approved targets, which is the case where a leak would be invisible: both answers
look plausible, and the wrong one would be published.

## What the body carries, and what it must not

It carries the vocabulary itself — `sourceText` and `targetText` — because that is the asset. What it
must not carry is the row's `sourceHash` (the 32-character lookup key, an implementation detail that
invites a client to compute its own), the `organizationId`, or any actor. The absence is held by two
layers, the DTO mapper and `additionalProperties: false`, so it is asserted over the raw body.

## Scenarios

| #   | Given / When                                                                                  | Then                                                                                                                 | Class      |
| --- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | Two approved units, the older one touched last                                                | 200 in `updatedAt desc` order, with `total`, `page` and `pageSize` — newest change first, not newest row             | happy      |
| S2  | `?page=2&pageSize=1` over two units                                                           | 200 with the second unit alone and `total: 2` — the envelope counts every match                                      | list       |
| S3  | An organisation whose memory is empty                                                         | 200 with `units: []` and `total: 0`                                                                                  | list       |
| S4  | The same source string approved differently in two organisations, read by an operator in each | Each sees exactly its own target, `total: 1` from both sides — the leak that would publish the wrong phrasing (AC 1) | ownership  |
| S5  | `?limit=5`; `?pageSize=101`; `?page=0`                                                        | 400 `REQUEST_VALIDATION` each — refused, not ignored or clamped (#530, #531)                                         | validation |
| S6  | `?locale=fa`                                                                                  | 200 — `locale` is injected into every querystring by the validator, so it is never an unknown key                    | validation |
| S7  | POST, PATCH, PUT and DELETE on this path                                                      | 404 from the router: the memory has no write surface at all                                                          | edge       |
| S8  | A successful read, watching the ledger                                                        | No `ModelUsage` row is written and no provider is reached — a read of the savings asset costs nothing (AC 4)         | round-trip |
| S9  | No cookie; a garbage token; a signed-in customer                                              | 401, 401, 403, with no `details.fields`                                                                              | unauth     |
| S10 | An admin whose role does not hold `content:manage`                                            | 403                                                                                                                  | forbidden  |
| S11 | The raw body of a successful read                                                             | Carries `sourceText` and `targetText`; carries no `sourceHash`, no `organizationId`, no actor                        | pii        |

**Not applicable.** `round-trip` for a write, `conflict`, `notfound` — there is no write surface and no
id in the path (S7 is the assertion of that). `locale` as a content class — the units _are_ per-locale
data; the endpoint does not negotiate a response language. `feature-gate`, `ratelimit` — none declared,
and AC 4 is the reason it matters here: nothing on this surface is metered because nothing on it can
reach a provider.

## Cross-references, not copies

What the memory _learns_ and _serves_ is `test/integration/translation-memory.test.ts` — the human
correction that teaches it, the field-kind discrimination, the stale-source miss, the serve that wrote
no row because the sister failed — and the key's normalisation is `test/unit/translation-memory.test.ts`.
This document adds the surface only.
