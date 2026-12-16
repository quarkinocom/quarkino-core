---
id: PUT /admin/shipping/methods/{methodId}/window
auth: admin
feature: "—"
test: test/endpoint/admin/delivery-window.test.ts
dependsOn:
  - POST /admin/shipping/methods
  - GET /admin/shipping/methods/{methodId}/window
settings: []
i18n: error messages only
notes: "🔴 A FULL REPLACE. An omitted field returns to its default — timezone to UTC, holidays to []."
---

# PUT /admin/shipping/methods/{methodId}/window — scenarios

- **Auth:** admin · **Permission:** `shipping.edit`
- **Depends on:** `POST /admin/shipping/methods`; read back with
  `GET /admin/shipping/methods/{methodId}/window`
- **Test:** `test/endpoint/admin/delivery-window.test.ts`
- **Perf (measured):** p95 **28ms** against the tier-4 budget (good ≤ 100 ms, great ≤ 50 ms) → **pass (great)**. Benched with an admin session (#762); record: `docs/endpoints/perf/`.

## 🔴 It replaces. It does not merge.

`upsertWindowConfig` builds its values with `data.leadDays ?? 0`, `data.holidays ?? []`,
`data.timezone ?? "UTC"` and so on, then writes that object as both the `create` and the `update`.
**Every field the caller omits is written back at its default.**

That is correct PUT semantics and it is what the summary says — "create or replace". It is also the
sharpest edge on this surface: a panel that PATCHes-by-PUT to change one number wipes the holiday
list, clears the cut-off, and moves an Italian courier's calendar to UTC. Nothing in the response
signals it, because the response is the row that was just written and it looks perfectly valid.

So S3 exists, and it asserts the loss rather than the change. If this endpoint ever grows merge
semantics, S3 is the test that has to be deliberately rewritten — which is the point.

## Validation runs in two places, and they answer differently

## One capability, four permissions

The routes declare `shipping.view`, `shipping.list`, `shipping.create`, `shipping.edit` and
`shipping.destroy`, but all five expand from the single `shipping:manage` capability
(`legacy-aliases.ts`: `{ resources: ["shipping"], actions: MANAGE }`). So a forbidden actor is denied
**all** of them together — an admin who may read the calendar but not change it is not expressible
today. The scenario below asks for the refusal that exists, not the one the permission names imply.

`windowBodySchema` bounds the shapes (`leadDays` 0–365, weekday integers 0–6, `cutoffTime` at most
five characters) and a violation is a **400 `REQUEST_VALIDATION`**. `assertWindowValid` then checks
the meanings — a real IANA zone, `HH:MM`, well-formed ISO holidays — and a violation is a **422
`VALIDATION_FAILED`** with `details.fields` naming the field. Both are part of the contract and a
client switching on status alone will get one of them wrong.

| #   | Given / When                                                            | Then                                                                                                                | Class              |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------ |
| S1  | a method with no window, a complete body                                | 200 with the saved window; a following GET returns the same values                                                  | happy + round-trip |
| S2  | a second PUT with different values                                      | 200; the row is replaced, not duplicated — one config per method                                                    | happy              |
| S3  | 🔴 a window with holidays and `Europe/Rome`, then PUT `{ leadDays: 3 }` | 200, and the GET shows `holidays: []`, `cutoffTime: null`, `timezone: "UTC"` — the replace is asserted, not assumed | round-trip         |
| S4  | `timezone: "Mars/Olympus"`                                              | 422 `VALIDATION_FAILED`, `details.fields.timezone` — checked against `Intl`, not a regex                            | validation         |
| S5  | `cutoffTime: "25:00"`, and separately `holidays: ["not-a-date"]`        | 422 each, naming `cutoffTime` and `holidays` in `details.fields`                                                    | validation         |
| S6  | `leadDays: 400` (schema maximum is 365)                                 | 400 `REQUEST_VALIDATION` — the schema refuses before the service sees it                                            | validation         |
| S7  | the same body PUT twice                                                 | identical 200s and exactly one `ShippingWindowConfig` row for the method                                            | conflict           |
| S8  | a method id that does not exist                                         | 404 `shipping.method_not_found`, and no row is written                                                              | notfound           |
| S9  | no cookie; then an admin without `shipping:manage`                      | 401, then 403 — and the window is unchanged after both                                                              | unauth + forbidden |

**Not applicable:** `list`, `ownership`, `feature-gate` (instance-wide, unflagged), `pii`,
`ratelimit` (admin default).
