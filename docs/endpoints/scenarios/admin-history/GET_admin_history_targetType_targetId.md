---
id: GET /admin/history/{targetType}/{targetId}
auth: admin
feature: "—"
permission: "—"
test: test/endpoint/admin/history-read.test.ts
dependsOn: []
settings: []
i18n: per-locale
notes: "🔴 The gate follows the TARGET, not the route — one handler, eight target types, and the capability required is whichever the target needs."
---

# GET /admin/history/{targetType}/{targetId} — scenarios

- **Auth:** admin · **Test:** `test/endpoint/admin/history-read.test.ts`

One route, every tracked target type. The capability is not the route's; it is the target's, resolved per request.

> **On the gate.** The gate is resolved per request from the registry: whatever capability the TARGET type needs. There is no static permission on this route, and the inventory's column is empty for that reason.

## Scenarios

| #   | class       | expectation                                                                                                                              |
| --- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | list        | returns a record's changes, newest first, with human labels                                                                              |
| S2  | pii         | shows a personal field as changed WITHOUT its values (AC1)                                                                               |
| S3  | 🔴 pii      | withholds BOTH values, and neither string is anywhere in the payload (T30.74 AC 2)                                                       |
| S4  | 🔴 happy    | renders a column with no catalogue entry as its own name, never blank (T30.74 AC 5)                                                      |
| S5  | happy       | shows the values of a field whose sensitivity allows them                                                                                |
| S6  | happy       | records no row at all for a field the registry does not track (AC2)                                                                      |
| S7  | forbidden   | refuses a user's history to an admin who may not read users (AC3)                                                                        |
| S8  | happy       | allows the SAME admin an order's history — the gate follows the target (AC3)                                                             |
| S9  | unauth      | refuses an anonymous caller                                                                                                              |
| S10 | locale      | localises field labels for the requested locale (AC4)                                                                                    |
| S11 | notfound    | answers 404 for a target type that keeps no history                                                                                      |
| S12 | notfound    | answers 404 — not 403 — for a record that does not exist                                                                                 |
| S13 | ratelimit   | caches nothing shared — a history is gated values                                                                                        |
| S14 | 🔴 notfound | F-037: a subscription or a claim item of another organisation answers 404; in its own, 200 (`test/endpoint/admin/history-reach.test.ts`) |

## 🔴 The gate follows the target (AC 1)

The same route refuses a user's history to an admin who may read orders and serves that admin an
order's. One handler, one path, and the answer depends on what `{targetType}` names — which is why the
scenario class here is eight target types against one handler rather than eight handlers.

## 🔴 404, never 403, for a target the caller cannot see (AC 3)

A 403 would confirm the id is real. So an invisible record and a non-existent one give the same
answer, and an untracked target type gives 404 rather than an empty page — "no history" and "no such
history" stay distinguishable without either becoming an oracle (AC 4).

## 🔴 What this bundle added

Two scenarios, both against columns nothing was asserting:

- **S2** — `handedOverTo` is recorded as `changed`, and its own schema comment calls it "a PERSON'S
  NAME, free text, and frequently a THIRD PARTY". The sibling scenario asserts the new value's string
  is absent and the old value's field is null — one of each pair. S2 asserts the other two, over two
  successive updates so the old value is a real string rather than never-set.
- **S8** — **20 of the 64 tracked fields have no `history.field.<type>.<column>` catalogue entry**:
  every `order` handover column, every `entry` pin column, all of `claim_item` and all of
  `subscription`. `fieldLabel` passes `{ fallback: field }` for exactly that, and nothing asserted it.
  A regression in the fallback would empty a third of the panel's labels without failing a test.
  Sabotage: setting the fallback to `""` reddens S8 alone.

## Each module says who sees its records (F-037)

The kernel answers for its own models (people, settings, grants). A module's tracked model is
answered by the module, through `visibleAmong` in its `history` declaration: an order and an entry
carry their organisation, a claim item is reached through its claim's order, and a subscription
through its plan. A module model that declares no answer shows its history to nobody.
