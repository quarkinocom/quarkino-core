# Bulk actions

Tick forty rows, choose a verb, press once. The grid of every list that has verbs uses the same two operations: what may I do here,
and do it. Each row succeeds or fails by itself.

## Who, and what must be true first

- **Operator** with the list's own capability **and** the action's. There is no permission for "bulk" as such.
- Some actions belong to a feature: off, they are unknown.
- 200 ids at most in one call; they are done one after another while the caller waits. There is no job.

| List             | Verbs                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| `entries`        | `publish`, `unpublish`, `duplicate`, `pin`, `unpin`, `delete`, `apply_label`, `remove_label`                  |
| `orders`         | `advance`, `apply_label`, `remove_label`                                                                      |
| `users`          | `deactivate`, `reactivate`, `delete` (the erasure of 15-data-support), `set_customer_group`, both label verbs |
| `cases`          | `set_status`, both label verbs                                                                                |
| `case_documents` | `approve`, `reject`                                                                                           |
| `coupons`        | `delete`                                                                                                      |
| `submissions`    | `mark_read`, `mark_unread`, `set_status`                                                                      |
| `ugc`            | `approve`, `reject`, `spam`                                                                                   |
| `media`          | `delete` (never forced: one that is in use fails)                                                             |

`users` is for an operator who speaks for the instance: 403 `user.instance_only` to anyone else ([D-013](../../decisions/D-013-whose-people-an-operator-sees.md)).

## The map

```mermaid
flowchart TD
  S["Rows selected"] --> A["GET actions: the menu"]
  A --> C["Choose, fill its parameter"]
  C --> D["POST dryRun: gates, parameter, each record's check"]
  D -->|"400, 403, 422"| X["Nothing done"]
  D -->|"200, would succeed n, fail m"| Q["Are you sure: n records"]
  Q --> R["POST"]
  R -->|"200"| RES["results: ok, or errorKey, per id"]
  RES -->|"some failed"| F["Keep only the failed selected"]
  F --> C
  R -->|"no answer"| L["Reload the list; the audit row names what applied"]
```

## Journeys

### J1. Open the menu over a selection

**Where they are.** A list, three rows ticked.

1. → `GET /admin/bulk/{resource}/actions` → the verbs this operator may use here, each with a label in
   their language, its `labelKey` (#20 D14) and its
   `params`: for each one its key, type, whether it is required, what it means, and the only `values` it takes, as they are sent
   (a submission's status in capitals; a label by its key).

**Result.** A menu with nothing in it that will be refused for rights.

**If, and else.**

| What is different             | Answer                                  | What they see                                              | What next                                                                                                           |
| ----------------------------- | --------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A list with no verbs          | 200, empty                              | No ticks at all                                            | Ask before drawing the tick column                                                                                  |
| Not a resource                | 400 `admin.unknown_resource`            | A client fault                                             | —                                                                                                                   |
| Without the list's capability | 403 `admin.missing_capability_resource` | They could not be on the list                              | —                                                                                                                   |
| A verb's feature is off       | 200 without it                          | —                                                          | —                                                                                                                   |
| Another language              | 200                                     | Labels in the request's language, each with its `labelKey` | A module names its own with `labelKey`, from its catalogue; one with none keeps its declared label, `labelKey` null |

**What else changes.** Nothing. **Order and time.** Read it once per list. **Can it be taken back.** Nothing to.

### J2. Do it

**Where they are.** The menu, a verb chosen; some ask for something: a status, a label, a customer group, "pinned until".

1. A rehearsal → `POST /admin/bulk/{resource}` `{ action, ids, params, dryRun: true }` → 200 with `processed`, `succeeded` and `failed`
   counting what would succeed and fail, and `results` with every id, `ok`, and for a refusal the `error` and `errorKey` the real run
   gives. Nothing is written. Each record is judged alone: a refusal decided under a lock, or caused by an earlier id of the same
   batch (the second of two administrators, `user.last_admin`), shows only in the real run.
2. "Publish 40 entries?" → the same without `dryRun` → 200 `{ processed, succeeded, failed, results }`.
3. The panel says "38 done, 2 not", draws the two with their reasons by `errorKey`, and leaves only them ticked.

**Result.** Each row as if acted on alone.

**If, and else.** The gates come first and nothing is done when one refuses.

| What is different                                         | Answer                                                                                                                                                                                                                                                                                | What they see                                       | What next                                                                                  |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Unknown list / no right to it                             | 400 `admin.unknown_resource` / 403 `admin.missing_capability_resource`                                                                                                                                                                                                                | —                                                   | —                                                                                          |
| Unknown verb, or its feature off                          | 400 `admin.unknown_action`                                                                                                                                                                                                                                                            | The menu was stale                                  | Reload                                                                                     |
| No right to the verb                                      | 403 `admin.missing_capability_action`                                                                                                                                                                                                                                                 | —                                                   | —                                                                                          |
| Nothing ticked                                            | 400 `admin.provide_at_least_one_id`                                                                                                                                                                                                                                                   | —                                                   | —                                                                                          |
| 201 ids                                                   | 400 `admin.too_many_ids` with the maximum                                                                                                                                                                                                                                             | —                                                   | Send in portions. There is no "everything that matches"                                    |
| A parameter missing or wrong                              | 400 `admin.params_status_must_be_a_status`, `admin.params_status_must_be_a_valid`, `admin.params_status_must_be_a_valid_2`, `label.bulk_requires_label`, `entry.duplicate_scope_invalid`, `entry.pin_order_not_integer`, `entry.pin_until_invalid`, or 422 `customer_group.not_found` | The parameter marked                                | Correct                                                                                    |
| Entries, and one of them they may not see                 | 403 `admin.selection_not_visible` with the count                                                                                                                                                                                                                                      | All refused, and not which                          | Reload the list: what they may not see leaves it                                           |
| A record gone, another organisation's, in the wrong state | 200; that row `ok: false` with its own key                                                                                                                                                                                                                                            | A line per row                                      | —                                                                                          |
| The same id twice                                         | 200, once                                                                                                                                                                                                                                                                             | `duplicates` in the audit row                       | —                                                                                          |
| A row fails in a way no key describes                     | 200, `error: "Something went wrong."`, `errorKey: "INTERNAL_SERVER_ERROR"`; the fault is logged                                                                                                                                                                                       | "Could not be done"                                 | Try that row alone, or ask somebody to read the log                                        |
| The network dies at row 25                                | Nothing; the server goes on to the end                                                                                                                                                                                                                                                | —                                                   | **Do not press again** for `advance` or `duplicate`: reload; the audit row lists `applied` |
| Second click                                              | 200 twice                                                                                                                                                                                                                                                                             | Orders advanced two steps, entries duplicated twice | Disable the button while waiting                                                           |
| A gateway gives up before the end                         | 504 from the gateway; the work goes on                                                                                                                                                                                                                                                | —                                                   | As above. 200 orders with letters take long: send 50                                       |
| The session ends in the middle                            | The call was let in; it finishes                                                                                                                                                                                                                                                      | The next call is 401                                | —                                                                                          |
| Two operators, overlapping selections                     | 200 both                                                                                                                                                                                                                                                                              | The second's rows fail or repeat, by the verb       | —                                                                                          |

**What else changes.** Everything each single act changes: letters to customers, stock, search, caches, told in those folders; forty acts make forty letters.
**One** audit row, `bulk.<list>.<verb>`, with `applied`, `failures` and `duplicates`, and not the values before. The ops notification
`admin.bulk_action` when any row failed or there were 50 or more.

**Order and time.** In the order given. A row that fails does not stop the next. No lock over the selection: a record may change between rehearsal and
act.

**Can it be taken back.** Not as one. `unpublish`, `reactivate`, `unpin`, `remove_label` undo their twins on the same ids; deletions and `advance` do not come back. That is why no selection is refunded (#348): `advance` does not offer a refunded state (sent anyway, 400 `order.refund_one_at_a_time`), and an order whose move gives money back, one of the shop's own included, fails with that key. Refund from the order's own page, one at a time.

## Seen as a product

1. **Fixed (F-296):** a rehearsal runs each action's `check(id, params, ctx)`, the read half of `run`, and answers what would succeed and fail with
   the real run's key per record (`src/services/admin/bulk.service.ts`). A module's bulk action must declare `check`. It still cannot see a refusal
   decided under a lock or caused by an earlier id of the same batch.
2. **Fixed (F-083):** `settleItem` keeps a refusal's own sentence and key, and gives any other fault `"Something went wrong."` with
   `errorKey: "INTERNAL_SERVER_ERROR"`, logging it (`src/services/admin/bulk.service.ts`); a driver's message reaches neither the screen nor the
   audit row.
3. **Fixed (F-588):** `listBulkActions` renders each label in the request's language from `admin.bulk_label.<resource>.<action>`
   (`src/services/admin/bulk.service.ts`).
4. Not idempotent, synchronous, up to 200 acts in one request (checked). `Idempotency-Key` would make the second click and the lost answer harmless.
5. `set_customer_group`: the shape of the members in its parameter is loosely checked (checked by reading src/services/admin-bulk/customer-groups.bulk.ts).
6. `selection_not_visible` is told for entries only; other lists fail row by row (checked). One rule would be easier to explain.
7. `users.delete` in bulk is the erasure of two hundred people behind one dialog. Step-up applies only where the instance's policy says (checked: no
   fresh step-up on the route). Decide.

Open questions: "everything that matches this filter"? A job with progress over 50?

## Operations told here

| Operation                            | Journey | Scenario document                                                                       |
| ------------------------------------ | ------- | --------------------------------------------------------------------------------------- |
| `GET /admin/bulk/{resource}/actions` | J1      | [scenario](../../endpoints/scenarios/admin-platform/GET_admin_bulk_resource_actions.md) |
| `POST /admin/bulk/{resource}`        | J2      | [scenario](../../endpoints/scenarios/admin-platform/POST_admin_bulk_resource.md)        |
