---
id: GET /admin/orders/{id}
auth: admin
feature: "—"
test: test/endpoint/admin/orders-and-workflow.test.ts
dependsOn: [GET /admin/orders/]
settings: []
i18n: each event's message, made when it is read (#312), and error messages
notes: "Lines and events come with the order. `orders.view` is a different capability from `orders.list` — reading one order and reading the queue are separate rights. Carries `refundSupported` (#736): whether the gateway that took the payment can reverse it."
---

# GET /admin/orders/{id} — one order, with its history

**What the page needs beside the order (F-516).** The answer carries `availableMoves` (the workflow's moves from the order's state that the reader's own capabilities allow, each with the `status` to ask `PATCH .../status` with; none on a closed order) and `payment` (the customer's payment: the paid attempt, else the latest, else `null`), so the page joins neither the workflow nor the capabilities itself.

**Labels (F-230).** The answer carries `labels` (`key`, `name`, `colour`, `assignedAt`) beside the record: the labels on it that this operator may use, as the label list shows them; none is `[]`.

- **Tier:** 3 · **Auth:** admin (`orders.view`)
- **Test:** `test/endpoint/admin/orders-and-workflow.test.ts`

## The detail carries the trail

The response includes the order's lines and its `OrderEvent`s, which is what makes this the endpoint an
operator opens to answer "what happened to this order". `test/integration/admin-orders.test.ts` proves
the shape and the 404 under _shows an order's detail (lines + events) and 404s an unknown id_.

The scenario worth adding is what the trail says about **who** acted. Every event carries
`metadata.actor` — the actor's _kind_ — and, since #930, `metadata.adminUserId` where there is an
individual behind it. An admin-driven move used to record `system`, because the handler passed no
actor at all; S3 pinned that and is now the scenario that says the fix reached the surface an
operator actually reads.

Since **#987** there is a fourth kind, `operator`: an automatic move a named person caused — an
offline receipt confirmed, a payment recorded at the desk. It carries both the person and the reason
the workflow moved. A reader treating `actor` as a closed set of three will see it.

## Each event in the reader's language, the note apart — #312

An event keeps a catalogue key and its values, and its `message` is made when it is read, in the
reader's language: a move names the workflow's label as it stood, snapshotted with the key. An
event stored before keeps its English sentence as it is. What an operator typed on the move is
`note`, beside it; it was the event's `message` before, and a customer's export carried it (F-065).
S7 reads one order in fa and in en (`test/endpoint/admin/order-event-text.test.ts`).

## Whether the gateway can give the money back — #736

`refundSupported` says whether the gateway that took this payment can reverse it, so the desk can
avoid offering an action the shop's gateway has never been able to perform. It answers **only** that
question: whether this particular order may be refunded also depends on the payment having settled
and not already been reversed, which the `refunded` transition's guards answer with a reason.

It is `false` for three different facts — no gateway behind the order, a gateway the shop has since
unregistered, and a gateway that declares it cannot refund (ZarinPal). They collapse deliberately:
all three mean _do not offer this_, and whoever needs them apart is fixing the shop, not reading an
order. The attempt's own refusal names its reason.

Operator-only, on the `handedOverTo` reasoning: it is a fact about the shop's plumbing, and a
customer told "this cannot be refunded" would read it as a decision about their order.

## What came back

`refunds` lists every refund of the order, oldest first: the attempts, refused ones included, and the
store credit given back. The first six fields are the customer's, made by the same function
(`describeRefunds`), so the two reads cannot disagree. The rest is the shop's: which attempt, how the
refund is known (`source`), the gateway's reference and refusal, and who recorded or decided it. The
payment's own reference and the idempotency key are on neither. Tested in
`test/endpoint/admin/order-refunds.test.ts`:

| #   | Given / When                                             | Then                                                                   |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------- |
| R1  | no refund                                                | `[]`                                                                   |
| R2  | one of every kind                                        | each with its source, reference, refusal and person                    |
| R3  | 🔴 the customer's read beside the operator's             | the same six fields for every refund but the refused, and nothing more |
| R4  | 🔒 the body                                              | no idempotency key and no payment reference                            |
| R5  | a refund of ours, then more from the gateway's own site  | `GATEWAY` with its reference, then `NOTICE` for the difference         |
| R6  | a return whose event does not name it                    | `recordedByActorId: null`                                              |
| R7  | 🔒 no `orders.view`; an operator of another organisation | 403; 404; no refund is read                                            |
| R8  | the handover's answer                                    | the same list                                                          |
| R9  | the list of orders                                       | no `refunds`, and no refund read                                       |

## The customer's account (#130)

The detail carries `customerUserId`, the id of the account that placed the order and null for a guest's, so
the panel links the order to its customer's account, wallet and other orders without matching on the e-mail.
It is on the operator's shape only (`AdminOrder`); the customer's own order does not carry it.

## The consent it was placed under

`consentAcceptedAt`, `consentDocVersion`, `consentChannel` and `consentRecordedByUserId` read back what the
order keeps beside `consentMethod`. On an order an operator finalised, the version and the channel are the
`consent.docVersion` and `consent.channel` they gave. Where the customer agreed at the checkout, the channel
and the operator are null. All four are null on an unfinished draft. Operator's shape only.

## What a line comes to (#222)

Every line of an operator's order or draft carries `lineTotalCents`: the agreed price where an operator
set one, else the catalogue price, times the quantity. `unitPriceCents × quantity` is wrong on a line with
an agreed price, which is why the panel does not work it out. It is before the order's discount and
shipping. Tested with an agreed price in `test/endpoint/admin/order-desk-judgement.test.ts`.

## Two capabilities, one order

`orders.list` and `orders.view` are separate. An operator granted only the queue cannot open a row,
and one granted only the detail cannot browse. S5 asserts the pair from both directions, because the
guards are two adjacent lines in the route file and swapping them is invisible to any service test.

| #   | Given / When                                              | Then                                                                                               | Class              |
| --- | --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | an order with lines and a transition behind it            | 200; the lines and at least one event come with it                                                 | happy              |
| S2  | an unknown id                                             | 404 `NOT_FOUND`                                                                                    | notfound           |
| S3  | 🔴 the events after an admin moved the order              | `metadata.actor` is `"admin"` with the individual behind it (**#930**, fixed)                      | round-trip         |
| S6  | 🔴 an order paid through a gateway that cannot refund     | `refundSupported: false`; `true` for one that can (**#736**)                                       | happy              |
| S7  | 🔴 an event with an operator's note, read in fa and in en | each reader's language for the message; the note beside it; a row from before as stored (**#312**) | locale             |
| S4  | 🔴 any detail read                                        | no internal annotations in the body                                                                | pii                |
| S5  | no cookie; an admin without `orders.view`; a customer     | 401, 403, 403                                                                                      | unauth + forbidden |
| S8  | the page of a paid order, in Persian                      | each of `availableMoves` has its `localizedLabel` in Persian beside the stored `label`             | i18n               |

**Not applicable:** `validation` (an id is the only input), `conflict`, `list`, `ownership`
(instance-wide), `feature-gate`, `locale`, `ratelimit`.
