---
id: PUT /admin/notifications/events/{key}/channels/{channelKind}/order
auth: admin
feature: "—"
test: test/endpoint/admin/notification-route-ordering.test.ts
dependsOn:
  - POST /admin/notifications/events/{key}/channels/{channelKind}/steps
settings: []
i18n: n/a
notes: "🔴 The WHOLE list is supplied. A partial reorder is refused, never guessed at."
---

# PUT /admin/notifications/events/{key}/channels/{channelKind}/order — scenarios

- **Auth:** admin · **Permission:** `notifications.edit`
- **Test:** `test/endpoint/admin/notification-route-ordering.test.ts`

## Why the whole list (issue AC 2)

`reorderRouteForAdmin` refuses unless `stepIds` names **every** step of the route, exactly once:

```ts
if (stepIds.length !== steps.length || stepIds.some((id) => !known.has(id))) {
  throw new BadRequestError({ messageKey: "notification.route_order_must_list_every_step" });
}
```

A move-one API would have to decide where the unnamed steps go, and that decision is wrong the first
time two operators reorder at once: each sends a move that is correct against the list they were
looking at, and the second silently reshuffles rows the first had just placed. Supplying the whole
list makes the second write **fail** instead, because the list it names no longer matches.

## 🔴 What the order decides, and how it is proved (issue AC 1)

The order is not decoration. `candidateChannels()` in `notify.ts` walks `group.steps` in position
order and builds the delivery job's `route` array from it; the delivery worker then attempts each
channel in that array in turn, one attempt row per try.

So the assertion is written **through a send**, not against the rows: configure two active channels
of the same kind, trigger the event, and record which channel the provider was handed first. Then
reorder and do it again. Reading the positions back would only prove the write landed — it would say
nothing about whether anything downstream reads them, which is the property that matters and the one
a refactor would break silently.

## The audit records what the route BECAME (#765, closed here)

A routing change decides which gateway a customer's message leaves by and what it costs, and the next
message uses the new order without a restart — there is no deploy record to read instead, so the log
is the only account there is.

Until #765 all three route mutations shared one action string, `notification_event.update`, with the
plain event edit and wrote **no metadata at all**. An auditor learned that somebody changed an
event's routing and nothing else: not what it became, and not even which of the four acts it was.

Both halves are closed here. Each mutation now writes its own action —
`notification_event.route_append`, `…route_remove`, `…route_reorder` — and carries the resulting
route as metadata: every step's id, channel kind, audience, bound channel and position.

🔴 **The order is computed in the controller, not taken from the read.** `findEventWithRoutes`
already returns the steps sorted by kind, audience and position, and that is exactly why the audit
does not lean on it: this metadata's whole content is an ORDER, so a repository clause somebody is
free to change would be an unstated premise of an auditor's record. The one thing the row asserts is
the one thing it computes.

The snapshot is the **whole event's** routes rather than the mutated one. A removal knows only a step
id, so there is no route to scope it to without reading the event back a second time — and the
question an auditor actually has is _where does this event's message go now_, which the whole set
answers and a fragment does not.

**What makes S7 an assertion rather than a shape check:** the recorded order is compared against the
permutation that was _replaced_, not merely checked for being an order. A snapshot taken one write
too early would contain a perfectly well-formed route and answer the auditor's question wrongly, and
only the comparison against the previous order can tell those apart.

## The measured cost, and why it is the closest to its budget

| p50   | p95   | p99    | rps |
| ----- | ----- | ------ | --- |
| 26 ms | 91 ms | 122 ms | 298 |

Tier 4, so **good ≤ 100 ms** — it passes with nine milliseconds to spare, the narrowest margin of
anything benched in this programme so far. The shape explains it: the handler loads the route,
validates the list against it, renumbers every row, and then **reloads the whole event** to build
the response. Four round trips where the other two endpoints in this bundle make three.

Recorded rather than acted on. Nine milliseconds of headroom is a fact a future change needs to
know, not a defect — but a fifth round trip added here would cross the budget, and this is the row
that will say so.

The two write endpoints beside it are **not benchable**, both for the same reason and it is not the
rate limiter: neither is idempotent. A second append is the duplicate refusal and a second delete is
a 404, so a load test measures the error path from its second request onward. That is exactly the
condition the harness now refuses to write a record for.

## Not applicable

`list`, `locale`, `feature-gate`, `ratelimit`, `pii` — as for the two endpoints above.
`conflict` is covered by S2: a stale list is the concurrent case, and it is a 400 rather than a 409
because the body is wrong about the world, not in conflict with another write in flight.

| #   | Given / When                                                           | Then                                                                                                                                       | Class              |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| S1  | a three-step route reordered to a new permutation                      | 200; the response lists them in the new order and positions are 0, 1, 2                                                                    | happy + round-trip |
| S2  | 🔴 a list naming only two of three steps, then one naming a foreign id | 400 `notification.route_order_must_list_every_step` both times; the order is untouched                                                     | validation         |
| S3  | 🔴 the event triggered under each of two orderings                     | the provider is handed the **first** step's channel each time — the order decides the gateway, proved through a send                       | happy              |
| S4  | the same order submitted twice                                         | 200 both times, and the second changes nothing — idempotent                                                                                | round-trip         |
| S5  | an admin without `notifications:manage`                                | 403, and the order is unchanged                                                                                                            | forbidden          |
| S6  | no cookie, then a garbage token                                        | 401 both times, and the order is unchanged                                                                                                 | unauth             |
| S7  | the audit row a reorder wrote                                          | actor, `notification_event.route_reorder`, and the resulting order — equal to the permutation asked for and **not** to the one it replaced | round-trip         |
