---
id: GET /admin/notifications/events/
auth: admin
feature: n/a
test: test/endpoint/admin/notification-events.test.ts
dependsOn: []
settings: []
i18n: group labels and descriptions are translated per request
notes: "The page unit is the GROUP, not the event — deliberately, and surprising enough to assert. A row whose definition was deleted survives only because TWO separate mechanisms cooperate, one layer apart."
---

# GET /admin/notifications/events/ — the grouped catalogue

- **Auth:** admin (`notifications.list` ← `notifications:manage`) · **Feature:** none
- **Test:** `test/endpoint/admin/notification-events.test.ts`

## Already covered elsewhere

`test/integration/admin-notification-events.test.ts` (M11 T11.2) proves the grouped shape with each
group's localised label, and the locale fallback. Referenced, not repeated.

## The page unit is the group

`?pageSize=1` returns one **group**, containing however many events that group holds — not one
event. The service fetches every matching event and pages the groups afterwards, and `total` counts
groups.

That is deliberate and the service says why: paginating events and grouping them afterwards would
split a group across two pages, which renders as two groups with the same name and cannot be told
from two real ones by the client receiving page two. S1 asserts it because a client that assumed the
usual unit would page through a hundred events a screen at a time while already holding all of them.

It is safe here for a reason that does not generalise: the set is bounded by the code registry, a
closed vocabulary with no user-generated growth.

## The stale row needs two mechanisms and gets both

`NotificationEvent` mirrors the code registry and `syncNotificationEvents` does not delete, so an
event removed from the code leaves its row, its routes and its customised templates behind. Those
rows are what an operator needs in order to notice and clean up.

Keeping them visible takes two separate things, written one layer apart:

1. the read takes `registry.length + STALE_ROW_MARGIN`, so a retired row is **fetched**;
2. `groupOf` falls back to `ops_platform`, so it is not then **dropped** by the grouping step —
   which only keeps declared group keys.

Either alone leaves the row invisible while the other's comment still claims it is handled. S2
asserts the row arrives, under that group. Measured: removing the `?? "ops_platform"` fallback
reddens S2 and S3 and nothing else, which locates the load-bearing half.

S3 adds the smaller half of the same rule — a stale row reports no declared variables rather than
guessing at them.

## Scenarios

| #   | Class     | Expect                                                                                                                                                                                                                                                                                 |
| --- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | list      | 200 — the page unit is the group and `total` counts groups                                                                                                                                                                                                                             |
| S2  | list      | 200 — an event whose definition is gone arrives under `ops_platform`                                                                                                                                                                                                                   |
| S3  | list      | 200 — a stale row declares no variables                                                                                                                                                                                                                                                |
| S4  | unauth    | 401 — no cookie                                                                                                                                                                                                                                                                        |
| S5  | forbidden | 403 — an admin without `notifications:manage`                                                                                                                                                                                                                                          |
| L1  | locale    | 🔴 200 with `Accept-Language: fa`, then `en` — every event's `label` in Persian, then English, with its `labelKey`; a row whose event is no longer declared keeps its stored label, `labelKey` null; descriptions as written (`test/endpoint/admin/notification-event-labels.test.ts`) |
