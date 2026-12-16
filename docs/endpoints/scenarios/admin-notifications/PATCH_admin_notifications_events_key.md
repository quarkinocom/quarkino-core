---
id: PATCH /admin/notifications/events/{key}
auth: admin
feature: n/a
test: test/endpoint/admin/notification-events.test.ts
dependsOn:
  - GET /admin/notifications/events/{key}
settings: []
i18n: n/a
notes: "The observable for `notify` is the DELIVERY ROW, not a provider call — `notify` queues. Every toggle scenario asserts the enabled side too, because '0 after disabling' is equally true when the trigger never produced anything."
---

# PATCH /admin/notifications/events/{key} — the event switch

- **Auth:** admin (`notifications.edit` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-events.test.ts`

## Already covered elsewhere

M11 T11.2 proves that toggling an event off makes `notify()` a no-op, asserted as a delivery count
of zero. Referenced. This document adds the half that count cannot carry on its own.

## 🔴 The baseline is the scenario

A column that stores `isEnabled` is worth nothing unless `notify` reads it, so the scenario triggers
the event on **both** sides of the toggle and counts delivery rows: one before, zero after.

The enabled side is not decoration. Without it, "zero deliveries after disabling" is equally
consistent with _the toggle works_ and with _this trigger never produced anything_ — and the second
was live during this bundle's own drafting. The first attempt asserted provider calls, got zero on
both sides, and would have read as a passing test had the enabled side not been asserted too.

The reason is worth writing down: **`notify` does not call a provider.** It writes a `QUEUED`
`NotificationDelivery` row and enqueues a job; the worker sends later. The two action endpoints on
this surface do send inline. So this bundle uses two different observables on purpose, and every
scenario names the one it means.

Measured: removing `notify`'s own `event.isEnabled` check reddens S1 and the test-send scenario that
depends on it, and nothing else.

## Scenarios

| #   | Class              | Expect                                                                       |
| --- | ------------------ | ---------------------------------------------------------------------------- |
| S1  | happy · round-trip | 200 — the column persists and the deliveries stop, one before and zero after |
| S2  | notfound           | 404 — an event key nobody declares, and no row is created                    |
| S3  | forbidden          | 403 — the event still fires                                                  |
| S4  | unauth             | 401 — no cookie, the event still fires                                       |
