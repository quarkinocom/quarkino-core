---
id: POST /admin/shipping/methods/{methodId}/slots
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-slots.test.ts
dependsOn:
  - POST /admin/shipping/methods
  - GET /admin/shipping/methods/{methodId}/slots
settings: []
i18n: error messages only
notes: "Two validation layers with two different statuses — 400 for shape, 422 for meaning."
perf:
  notBenchable: "a load test creates one slot per request — ~8,000 rows in ten seconds, and the endpoint's own cost changes as the table grows under it"
---

# POST /admin/shipping/methods/{methodId}/slots — scenarios

- **Auth:** admin · **Permission:** `shipping.create`
- **Depends on:** `POST /admin/shipping/methods`; read back with the slot list
- **Test:** `test/endpoint/admin/delivery-slots.test.ts`

## Creating capacity is creating a promise

A slot is a fixed number of seats the instance will sell on every bookable date. `capacity` is not a
display hint: `bookSlotAtomic` compares committed `BOOKED` rows against it and refuses the next
customer when they meet. Getting it wrong by one is one delivery too many, every day, until somebody
notices.

Nothing here prevents two slots from overlapping in time, and that is deliberate — an operator may
legitimately run "Morning 09:00–13:00" and "Early 09:00–11:00" as separate capacity pools. The
absence of an overlap rule is a decision worth stating so the next reader does not add one as a
"missing" validation.

## 400 and 422 are both validation, and they are not interchangeable

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

`createSlotBodySchema` requires `startTime`, `endTime` and `capacity`, pins the times to exactly five
characters and bounds capacity to 1–100000 — violations are **400 `REQUEST_VALIDATION`**.
`assertSlotValid` then checks that the times parse as `HH:MM` and that start is before end —
violations are **422 `VALIDATION_FAILED`** with `details.fields`. A client that highlights form
fields must read `details.fields` in both cases, and only the 422 carries the domain reason.

| #   | Given / When                                            | Then                                                                               | Class              |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------ |
| S1  | `{ startTime: "09:00", endTime: "13:00", capacity: 5 }` | 201 with the slot; a following list contains it with those exact values            | happy + round-trip |
| S2  | a second slot with a label and `sortOrder`              | 201; both slots list, and the optional fields persisted rather than being dropped  | happy              |
| S3  | `endTime` equal to `startTime`                          | 422 `VALIDATION_FAILED`, `details.fields.endTime` — "End must be after start"      | validation         |
| S4  | `capacity: 0`                                           | 400 `REQUEST_VALIDATION` — the schema's `minimum: 1` refuses it before the service | validation         |
| S5  | `startTime: "9:00"` (four characters)                   | 400 — the schema's fixed length is what makes `HH:MM` unambiguous                  | validation         |
| S6  | `{ startTime: "24:00", endTime: "25:00", capacity: 1 }` | 422 — five characters, so the schema passes and the regex is what refuses          | validation         |
| S7  | a method id that does not exist                         | 404 `shipping.method_not_found`, and no slot is created                            | notfound           |
| S8  | no cookie; then an admin without `shipping:manage`      | 401, then 403 — and the method still has no slots afterwards                       | unauth + forbidden |

**Not applicable:** `conflict` (no unique key on a slot — two identical bands are a legitimate pair of
capacity pools), `list`, `ownership`, `feature-gate` (instance-wide, unflagged), `pii`, `ratelimit`
(admin default).

## `weekdays` (#145)

A slot takes `weekdays` (ISO: 1 Monday to 7 Sunday; empty is every day). A booking on another day is
`400 checkout.delivery_slot_not_that_day`, and the day's `remaining` leaves the slot out. Test:
`test/endpoint/admin/delivery-slot-weekdays.test.ts`.
