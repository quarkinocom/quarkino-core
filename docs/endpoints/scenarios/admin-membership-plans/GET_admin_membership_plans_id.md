---
id: GET /admin/membership-plans/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/membership-plans.test.ts
dependsOn:
  - GET /admin/membership-plans/
settings: []
i18n: n/a
notes: "🔴 Answers 500 for every plan that exists (#1042). Its 404 is correct, which is the only part of it that works."
---

# GET /admin/membership-plans/{id} — scenarios

- **Auth:** admin · **Permission:** `membership_plans.view`
- **Test:** `test/endpoint/admin/membership-plans.test.ts`

## 🔴 This endpoint has never returned a plan (#1042)

`response: { 200: planResponseSchema }` describes the bare plan; `getPlanById` sends `{ plan }`. So the
only answers it can give are the refusals — 401, 403, 404 — and a 500 for everything else. It is a read,
so nothing is corrupted; what is lost is that **the endpoint cannot be used at all**.

This makes S1 the sharpest scenario in the bundle and also the simplest: a plan that exists, read by an
operator who may read it, answers 500.

## 🔴 Five gates, one key

The route asks for `membership_plans.list`, `.view`, `.create`, `.edit` and `.destroy` separately,
which reads as five powers an owner could hand out separately. Expanding every capability in the
vocabulary shows all five come from `settings:manage` and from nothing else, so no actor can hold any
one of them without the rest.

S7 asserts that rather than saying it in a comment, because it is the kind of claim that quietly stops
being true: the day a `membership_plans:manage` capability is added, S7 fails and whoever added it
learns that four `forbidden` scenarios in this bundle just became expressible. Related in shape to
**#989** — where no capability grants a scope suffix at all, so every `:own`/`:all_orgs` reading in this
controller's `orgScopeFor` call is unreachable.

## The 404 is a `findFirst` with the narrowing inside it

`planOrThrow` puts the organisation clause in the `where` rather than fetching and comparing, so
another organisation's plan is a 404 and not a 403. A 403 would confirm the plan, its id, and that
somebody else has it. S3 compares the two refusals byte for byte against an id that was never issued —
two responses that happen to agree today are not two that must.

## Not applicable

- `round-trip`, `conflict`, `list` — a read of one record.
- `locale`, `feature-gate`, `ratelimit` — nothing translated, no flag, not rate-limited.
- `pii` — asserted over the list body, which is the same DTO through the same mapper and is the one that
  serialises.

## Scenarios

| #   | Given / When                                                                                               | Then                                                                                                                                                                   | Class      |
| --- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| S1  | 🔴 A plan that exists, read by an operator who may read it                                                 | **500** — the response schema describes the entity where the controller sends an envelope (#1042)                                                                      | happy      |
| S8  | Plans with a product, with one kept from the reader's roles, with none                                     | `productTitle` is its title, null, null; `categoryName` beside the key; the list says the same (#222)                                                                  | happy      |
| S2  | An id that was never issued                                                                                | 404 in the standard envelope, never a 500 — the refusal path is the half that works                                                                                    | notfound   |
| S3  | 🔴 Another organisation's plan, and an id that never existed                                               | 404 to both, and the two bodies are identical                                                                                                                          | notfound   |
| S4  | An id longer than the schema's bound                                                                       | 400 naming `id`, before any lookup                                                                                                                                     | validation |
| S5  | No cookie, then a garbage token                                                                            | 401 both times                                                                                                                                                         | unauth     |
| S6  | An operator holding `content:manage` and not `settings:manage`                                             | 403                                                                                                                                                                    | forbidden  |
| S7  | 🔴 Each of the five permissions this route file gates on, expanded from every capability in the vocabulary | all five are granted by `settings:manage` and by nothing else — so a `forbidden` scenario per action is **not expressible**, asserted rather than claimed in a comment | forbidden  |
