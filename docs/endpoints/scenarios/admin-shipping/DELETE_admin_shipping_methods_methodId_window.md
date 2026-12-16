---
id: DELETE /admin/shipping/methods/{methodId}/window
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-window.test.ts
dependsOn:
  - PUT /admin/shipping/methods/{methodId}/window
settings: []
i18n: error messages only
notes: "Removes the CALENDAR only. Slots and their bookings are untouched — unlike deleting a slot."
perf:
  notBenchable: "idempotent by `deleteMany`, so every request after the first measures the no-op rather than the delete"
---

# DELETE /admin/shipping/methods/{methodId}/window — scenarios

- **Auth:** admin · **Permission:** `shipping.destroy`
- **Depends on:** `PUT /admin/shipping/methods/{methodId}/window`
- **Test:** `test/endpoint/admin/delivery-window.test.ts`

## The blast radius, which is smaller than the name suggests

Deleting a "delivery window" sounds like deleting delivery. It is not: `deleteWindowConfig` removes
one `ShippingWindowConfig` row — the lead days, closed weekdays, holidays, cut-off and timezone. The
method keeps its slots, and every `SlotBooking` on them is untouched.

That is worth asserting rather than assuming, because the neighbouring `DELETE /slots/{slotId}`
**does** cascade bookings away (see that document). Two deletes on the same subject, one destructive
and one not, is exactly the pair an operator will get wrong, and the pair a test should pin.

## Idempotent, by way of `deleteMany`

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

The repository uses `deleteMany({ where: { methodId } })`, which matches nothing and succeeds when
there is no window. So a second DELETE is another 204, not a 404 — the method's existence is the only
thing that can 404 here. That asymmetry is deliberate: an operator clicking twice has not made an
error, but an operator on the wrong method has.

| #   | Given / When                                            | Then                                                               | Class              |
| --- | ------------------------------------------------------- | ------------------------------------------------------------------ | ------------------ |
| S1  | a method with a configured window                       | 204; a following GET returns `{ window: null }`                    | happy + round-trip |
| S2  | DELETE again on the same method                         | 204 again — idempotent, because `deleteMany` matched nothing       | conflict           |
| S3  | 🔴 a method with a window, two slots and a live booking | 204; both slots still list, and the `SlotBooking` row still exists | round-trip         |
| S4  | a method id that does not exist                         | 404 `shipping.method_not_found` — not a silent 204                 | notfound           |
| S5  | no cookie; then an admin without `shipping:manage`      | 401, then 403 — and the window still resolves afterwards           | unauth + forbidden |

**Not applicable:** `validation` (no body, no query), `list`, `ownership`, `feature-gate`
(instance-wide, unflagged), `locale`, `pii`, `ratelimit` (admin default).
