---
id: PATCH /admin/notifications/events/{key}/channels/{channelKind}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-events.test.ts
dependsOn:
  - GET /admin/notifications/events/{key}
settings: []
i18n: n/a
notes: "AC 3 and AC 4 both live here. A disabled route leaves NO delivery row at all — not even a SKIPPED one — and that distinction is the point. Two different layers answer the two 400s, and the scenarios say which."
---

# PATCH /admin/notifications/events/{key}/channels/{channelKind} — the route toggle

- **Auth:** admin (`notifications.edit` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-events.test.ts`

## Already covered elsewhere

M11 T11.2 proves that binding a channel to a config works and that a bad or incompatible config is a
400, and that an audience with no route 404s. Referenced.

## AC 3, proved by triggering the event

> Disabling a channel for an event stops that channel's delivery while leaving the others firing,
> asserted by triggering the event.

S1 counts delivery rows on both sides of the toggle — one before, zero after — for the reason set out
on the event-switch document. S3 turns it back on and counts again, because a toggle that only
travels one way is not a toggle.

## The distinction S2 exists for

A disabled route leaves **no delivery row at all**, and specifically not a `SKIPPED` one.

That is the right behaviour and it is easy to get wrong in either direction. When a route exists but
no channel can carry it, `notify` writes a `SKIPPED` row naming the reason — a failure, and it should
leave evidence. A route the operator switched **off** is not a failure. `groupRoutes` drops it before
any delivery is considered, so the ledger stays clean and an operator reading `SKIPPED` rows is
reading real problems rather than their own configuration.

Measured: removing `groupRoutes`'s `if (!route.isEnabled) continue;` reddens S1, S2, S3 and the
test-send scenario for #931 — four scenarios, all predicted.

## AC 4: two 400s from two different layers

> An unknown event key or channel type 404s rather than creating a routing row for something that
> cannot fire.

It does, and the row count is asserted alongside every refusal. But the two invalid-kind cases are
answered in different places, and a scenario asserting only "400" would credit the wrong one:

- **S5**, an unregistered kind (`carrier-pigeon`), is refused by the route's **params enum** —
  `REQUEST_VALIDATION`. The service's own `channel_kind_unregistered` guard is unreachable through
  this endpoint. It is not redundant, because it is the write point for callers that are not this
  route, but this endpoint does not exercise it.
- **S6**, a registered kind this event does not route to (`inbox` on an email-only event), can only
  be answered by the service, which is the only thing that knows the event's declared channel set.

## Scenarios

| #   | Class      | Expect                                                                     |
| --- | ---------- | -------------------------------------------------------------------------- |
| S1  | happy      | 200 — disabling stops the delivery, one before and zero after              |
| S2  | happy      | 200 — and no `SKIPPED` row is written, because a decision is not a failure |
| S3  | happy      | 200 — re-enabling restores it                                              |
| S4  | notfound   | 404 — an unknown event key creates no routing row                          |
| S5  | validation | 400 — an unregistered kind, refused by the params enum                     |
| S6  | validation | 400 — a registered kind this event does not route to                       |
| S7  | notfound   | 404 — an audience this event has no route for                              |
| S8  | validation | 400 — binding a channel that does not exist                                |
| S9  | forbidden  | 403 — the route still fires                                                |
| S10 | unauth     | 401 — no cookie                                                            |
