---
id: GET /me/orders/{id}/tracker
auth: user
feature: "—"
test: test/endpoint/orders/order-tracker.test.ts
dependsOn:
  - GET /me/orders/{id}
  - POST /orders/lookup
settings: []
i18n: per-locale
notes: "An allow-list, and the only test that can tell one from a denylist is the one about an event kind that has never existed."
---

# GET /me/orders/{id}/tracker — scenarios

- **Auth:** user
- **Depends on:** `GET /me/orders/{id}`, `POST /orders/lookup`
- **Test:** `test/endpoint/orders/order-tracker.test.ts`

## Almost every assertion here is an absence

The tracker is a filtered projection of the same timeline an operator reads. It renders — that is
the easy half, and a suite that checks it would pass against a projection that leaks every internal
note. What the endpoint is actually for is the entries that must **not** appear and the words that
must **not** travel.

Three things can leak, and they leak differently:

- **An event kind nobody reviewed.** The filter is an allow-list keyed on `(kind, type)`, so an
  internal event added by a later milestone is invisible by default. A denylist would be shorter and
  wrong in one specific way — next year's event becomes customer-facing until somebody notices.
- **An operator's free text.** `OrderEvent.message` is written for colleagues; "customer sounded
  annoyed, refunded to keep the peace" is a real shape of note. The label is rendered from the
  catalogue key, and the entry shape has no field that could carry the stored message.
- **An internal note beside a fulfilment step.** `note.recorded` and `fulfilment.packed` are rows in
  the **same table**, so a filter that fired on the source rather than the kind would hide one and
  show the other — and would look correct in a test that only checked the note was gone.

## Where each claim is proved, and why it is split

`test/integration/order-tracker.test.ts` already tests the projection as a function: the undeclared
kind, the note beside the node, the free text, the claim milestones, the empty order, both message
catalogues. Those are not repeated here. Two tests of one rule disagree the day the rule changes.

What the endpoint file adds is everything the function cannot show:

- the **response schema** is the layer that decides whether an entry could carry a stored message at
  all, and a service-level test never meets it;
- the **two 404s** and the guest lookup's mismatched email are properties of the wire, not of the
  projection;
- the **removal** of `events` from the customer's order read is a claim about two other endpoints'
  bodies.

That split is deliberate and worth stating, because the same shape went wrong in T30.121: a service
covered thoroughly by tests that call it as a function, with two endpoints answering 500 underneath.

## The 404 is one 404, on both doors

A stranger's tracker request and a request for an id that never existed produce byte-identical
bodies, and the guest lookup answers a mismatched email the same way it answers an order number that
does not exist. Both are compared whole rather than by status code: a differing message would say
whether the id exists, which is the oracle the criterion refuses.

## Two returns, told apart

An order can carry two returns, and "Return received" twice with nothing to distinguish them is
worse than not showing it. Each claim entry carries its own `claimNumber` — the number the customer
already has, never the claim's id. The existing service test uses one claim and asserts the set of
references equals that one number, which passes for an implementation that stamps the first claim's
number on every entry. S6 uses two.

| #   | Given / When                                                            | Then                                                                                             | Class     |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| S1  | a delivered order with an operator's note on the same timeline          | 200; `created` then `delivered`, oldest first, no note                                           | happy     |
| S2  | 🔴 an `OrderEvent` of a type nobody declared, seeded by the test        | absent from the wire; the declared entries beside it are present                                 | happy     |
| S3  | 🔴 an operator's free text on a delivered event                         | the sentence is nowhere in the raw body, **and no entry carries a key beyond the five declared** | pii       |
| S4  | 🔴 `note.recorded` and `fulfilment.packed` on the same order            | the note is absent while the packed step is present — same table, different kind                 | pii       |
| S5  | 🔴 events written newest-first                                          | the response is oldest-first regardless of insertion order                                       | happy     |
| S6  | 🔴 an order carrying **two** returns                                    | each claim's entries carry that claim's own number                                               | happy     |
| S7  | an order with nothing but its creation event                            | 200 with one entry — not an error, not an empty envelope                                         | happy     |
| S8  | 🔴 `events` on the customer's read and the operator's, in one test      | gone from the customer's body, still on the operator's — a filter, not a deletion                | happy     |
| S9  | the customer's order **list**                                           | has lost `events` too                                                                            | list      |
| S10 | 🔴 a stranger's id, and an id that never existed                        | 404 with **byte-identical** bodies                                                               | ownership |
| S11 | 🔴 the guest lookup with a mismatched email, and with an unknown number | 404 with **byte-identical** bodies — no oracle on that door either                               | ownership |
| S12 | the guest lookup on a real order                                        | carries the tracker, and still no free text                                                      | happy     |
| S13 | `?locale=fa`, then the default                                          | the label is in the caller's locale in both catalogues                                           | locale    |
| S14 | no cookie, then a garbage token                                         | 401 both times, same envelope                                                                    | unauth    |
| S15 | a user with a password hash and a phone on the order                    | no credential or internal annotation in the body                                                 | pii       |

## 🔴 Which layer actually keeps the words out

Established by sabotage rather than by reading, and it changed what S3 asserts.

Making the projection emit `OrderEvent.message` on every entry left **all fifteen tests green**.
The field never reached the wire, because fast-json-stringify serialises only what
`orderTrackerResponseSchema` declares. Only when the schema was widened to declare `message` did
S3, S1 and S12 go red.

The same held for the removal of `events` from the customer's order: deleting the mapper's
`const { events: _events, ... }` reddened nothing, because `customerOrderSchema` does not declare
`events` either.

So in this codebase the **response schema is the guard for every omission**, and the mapper is
defence in depth. Two consequences worth carrying:

- To prove an omission, break the schema. A mapper-level sabotage reddens nothing and reads exactly
  like "the test does not catch this".
- S3 is therefore written as a claim about the **shape** — every entry's keys are exactly the five
  declared — rather than as a search for a particular sentence. A sentence-absence check passes
  against a projection that emits a message the schema happens to strip today; the shape check is
  the thing the criterion actually asks for.

No leak exists today: every consumer of the customer order DTO is behind a route with a response
schema.

**Not applicable:** `validation` — the endpoint takes no body and no query but `locale`, and
`orderIdParamsSchema` declares `id` as a bare string with no bounds, so there is no input that can
be malformed rather than simply unknown; an unmatched id is S10's 404. `round-trip` (read-only),
`forbidden` (ownership is the whole authorisation and it answers 404), `conflict`, `feature-gate`
(not behind a flag), `ratelimit` (app default).
