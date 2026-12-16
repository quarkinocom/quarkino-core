---
id: GET /admin/shipping/methods/{methodId}/window
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-window.test.ts
dependsOn:
  - POST /admin/shipping/methods
settings: []
i18n: error messages only
notes: "An unconfigured window is 200 `{ window: null }`; only an unknown METHOD is 404."
---

# GET /admin/shipping/methods/{methodId}/window — scenarios

- **Auth:** admin · **Permission:** `shipping.view`
- **Depends on:** `POST /admin/shipping/methods` — a window belongs to a method and cannot exist
  without one.
- **Test:** `test/endpoint/admin/delivery-window.test.ts`
- **Perf (measured):** p95 **14ms** against the tier-4 budget (good ≤ 100 ms, great ≤ 50 ms) → **pass (great)**. Benched with an admin session (#762); record: `docs/endpoints/perf/`.

## The distinction this endpoint exists to make

**No window and no method are different answers.** A method with no window config is a real,
supported state — it simply has no delivery calendar — and it answers `200 { window: null }`. A
method id that does not exist answers `404`. A screen that cannot tell them apart shows "not found"
to an operator whose method is fine and merely unconfigured, and the fix they then attempt is the
wrong one.

The response schema is `{ window: oneOf [windowConfigSchema, null] }`, so the null is part of the
contract rather than an accident of serialisation.

## What the fields mean, because they schedule real couriers

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

`leadDays` is preparation time, `maxAdvanceDays` how far ahead booking opens, `closedWeekdays` is
0=Sunday…6=Saturday, `holidays` are ISO dates, `cutoffTime` is `HH:MM` **read in `timezone`**, not
the server's. `timezone` defaults to `UTC`, and a wrong one silently mis-schedules everybody — which
is why the write path validates it against `Intl.DateTimeFormat` rather than a regex.

| #   | Given / When                                      | Then                                                                                   | Class     |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------- | --------- |
| S1  | a method with a fully configured window           | 200; every field round-trips — lead days, closed weekdays, holidays, cut-off, timezone | happy     |
| S2  | a method that has never been given a window       | 200 `{ window: null }` — **not** 404, and not an empty object                          | happy     |
| S3  | a method id that does not exist                   | 404 `shipping.method_not_found` in the standard envelope, never a 500                  | notfound  |
| S4  | no admin cookie, then a garbage token             | 401 both times, and the body never says whether the method exists                      | unauth    |
| S5  | an admin without the `shipping:manage` capability | 403; the window is not disclosed in the error                                          | forbidden |

**Not applicable:** `round-trip` (read-only), `conflict`, `list`, `ownership` and `feature-gate`
(`ShippingWindowConfig` is declared `global_` in `scoped-tables.ts` — instance-wide by design, with
no organisation column to scope by and no flag gating the surface), `pii` (nothing here identifies a
person), `ratelimit` (the admin default applies; the route sets none of its own).
