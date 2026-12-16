---
id: POST /admin/notifications/events/{key}/templates/{channelKind}/test-send
auth: admin
feature: n/a
test: test/endpoint/admin/notification-templates.test.ts
dependsOn:
  - GET /admin/notifications/events/{key}/templates/{channelKind}
settings: []
i18n: n/a
notes: "Nearly all of this endpoint's security surface is already proved under #343 in the M11 suite. What is added is AC 4 applied here — the unknown key and the unsupported kind."
---

# POST /admin/notifications/events/{key}/templates/{channelKind}/test-send — one real message

- **Auth:** admin (`notifications.create` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-templates.test.ts`

## Already covered elsewhere — and this one is nearly all of it

`test/integration/admin-notification-templates.test.ts` proves, under `#343`, that this endpoint
refuses a caller-supplied destination outright, sends only to the operator's own **verified**
address and marks it a test, refuses when that address is unverified, records a test send that did
not go out rather than dropping it, and is refused at the route gate without the capability.

That is the whole of AC 5 and most of AC 2 for this endpoint, and re-asserting any of it here would
create a second test of one rule.

## What is added

AC 4 applied to this route: an unknown event key is a 404 and a registered kind the event does not
route to is a 400 — the template surface's own validation, not the routing surface's. Plus the 401
and 403 paired with "and nothing is queued", because a refusal that still enqueued would be the
failure worth catching and the status code alone cannot see it.

Note the contrast with the **event** test send, one document over. That one fires through a disabled
event and reports plain success (#931). This one is the better-behaved of the two, and the pair is
worth reading together when #931 is fixed.

## Scenarios

| #   | Class      | Expect                                               |
| --- | ---------- | ---------------------------------------------------- |
| S1  | notfound   | 404 — an event key nobody declares                   |
| S2  | validation | 400 — a registered kind this event does not route to |
| S3  | forbidden  | 403 — and nothing is queued                          |
| S4  | unauth     | 401 — and nothing is queued                          |
