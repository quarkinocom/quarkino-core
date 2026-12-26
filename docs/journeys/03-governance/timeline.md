# The timeline

A record's story in one column: what the order desk, the case workflow and the system did, newest first. Some steps may be
**confirmed**: a person puts their name to "yes, the documents did arrive", and the customer may be told.

## Who, and what must be true first

| Record  | May read                             | May confirm             | What is merged in      | Steps that may be confirmed                         |
| ------- | ------------------------------------ | ----------------------- | ---------------------- | --------------------------------------------------- |
| `order` | `orders:manage` or `orders:author`   | `orders.process`        | The order's own events | `fulfilment.packed`, `fulfilment.handed_to_courier` |
| `case`  | `cases:manage` or `cases:author`     | `cases.process`         | The case's own events  | `review.documents_received`                         |
| `entry` | `content:manage` or `content:author` | any `content.*.publish` | nothing                | `review.approved`                                   |

- The record is in the acting organisation.
- A node of the timeline's own table has `source: "node"`; a borrowed one `order_event` or `case_event` and can never be confirmed.
- A person records a step with `POST /admin/timeline/{targetType}/{targetId}/nodes`: one of the kinds the table above lists for that record, with an optional note for colleagues. The note stays on the node and is not on the customer's tracker, which is built from the kind alone. Only the person who may confirm on that kind of record may record one.

## The map

```mermaid
flowchart TD
  R["Record's page"] --> T["GET timeline"]
  T --> B["Borrowed events: read only"]
  T --> N["Own nodes: recorded by POST nodes"]
  N -->|"confirmable and not confirmed"| C["POST confirm"]
  C -->|"200"| OK["Name and time on the step; audit; an order's customer is told"]
  C -->|"confirmed already"| X1["409"]
  C -->|"not that kind of step"| X2["409"]
  C -->|"may read, may not vouch"| X3["403"]
```

## Journeys

### J1. Read what happened to it

**Where they are.** An order's, case's or entry's page, _Timeline_.

1. → `GET /admin/timeline/{targetType}/{targetId}` (paged) → nodes, newest first, with an exact total across both sources. Each: a label in the
   reader's language, when, `actorKind`, actor, `confirmable`, `confirmedAt`, `confirmedBy`, payload. An order event's payload is
   its metadata, its `message` in the reader's language, made when it is read (#312; one stored before keeps its English
   sentence), and the `note` an operator typed on the move, which the customer's tracker never reads (F-065).
2. To add a step → `POST /admin/timeline/{targetType}/{targetId}/nodes` `{ kind, type, note? }` → 201 with the node as the read shows
   it. Asked in this order: a kind of record with no timeline (404 `timeline.target_not_supported`), the confirm permission of that
   kind of record (403 `auth.you_do_not_have_permission_to`), the record in the acting organisation (404 `timeline.target_not_found`),
   a declared kind (409 `timeline.kind_not_declared`). A note of spaces is dropped; over 1000 characters is 400. Audit
   `timeline_node.record`. Nothing is sent to the customer until the step is confirmed (J2).

**Result.** The story, as far as it was recorded.

**If, and else.**

| What is different                 | Answer                                   | What they see                                          | What next                                  |
| --------------------------------- | ---------------------------------------- | ------------------------------------------------------ | ------------------------------------------ |
| A kind with none                  | 404 `timeline.target_not_supported`      | No tab                                                 | —                                          |
| Without the right                 | 403 `auth.you_do_not_have_permission_to` | No tab                                                 | Same answer for a real and an invented id  |
| Gone, or another organisation's   | 404 `timeline.target_not_found`          | —                                                      | —                                          |
| An entry                          | 200, its recorded steps only             | Empty until somebody records `review.approved`         | Nothing is borrowed for an entry           |
| A workflow step an owner invented | 200                                      | Its bare code as label                                 | No word in any language: show it as a code |
| By the system                     | 200, `SYSTEM`, actor null                | "System"                                               | Do not draw it as a deleted person         |
| By somebody erased                | 200, `ADMIN`, a deleted actor            | "A deleted account"                                    | —                                          |
| A case event                      | 200, `actorKind: null`                   | The table does not say officer or applicant            | Draw the name alone                        |
| Page 40 of a long one             | 200                                      | Slower: both sources are read to that depth and merged | —                                          |

**What else changes.** Nothing. **Order and time.** Two events in one millisecond may come either way.
**Can it be taken back.** Nothing to take back.

### J2. Vouch for a step

**Where they are.** The same column, a step with _Confirm_: drawn when `confirmable` and `confirmedAt` is null.

1. "Documents received: you confirm this in your name. The customer will be told." →
   `POST /admin/timeline/nodes/{nodeId}/confirm` → 200 with the node.

**Result.** `confirmedAt` and who. The customer gets `timeline.node_confirmed`, by email, and by text where an operator switched its text route on (seeded off, #69): the step in **their** language (a
guest's: the instance's default) and the order's number.

**If, and else.**

| What is different                                | Answer                                        | What they see                                           | What next                                            |
| ------------------------------------------------ | --------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------- |
| No such node                                     | 404 `timeline.node_not_found`                 | —                                                       | Told before the right is asked, accepted in the code |
| May not read / record gone                       | 403 / 404 `timeline.target_not_found`         | —                                                       | —                                                    |
| May read, may not confirm                        | 403 `auth.you_do_not_have_permission_to`      | No button                                               | Somebody with the right                              |
| A note, a request                                | 409 `timeline.kind_not_confirmable`           | No button                                               | —                                                    |
| Confirmed already, or a second click             | 409 `timeline.already_confirmed`              | Reload: it shows whose                                  | —                                                    |
| Two people in the same instant                   | One 200, one 409 `timeline.already_confirmed` | The first name stands                                   | Reload: it shows whose                               |
| A guest's order                                  | 200                                           | The letter's step is in the instance's default language | —                                                    |
| No email on the order, and the text route is off | 200                                           | Nobody is told, nothing says so                         | —                                                    |

**What else changes.** Audit `timeline node confirm` with record and kind. One letter per node: the dedupe key names the node, so a second
"packed" node of the same order (two parcels) is its own letter, and a retry of one confirmation sends none.

**Order and time.** The confirmation claims the node (`confirmedAt: null` in the update's `where`), so of two at once exactly one wins.
Audit and letter come after the write and cannot undo it.

**Can it be taken back.** No. The customer has been told.

## Seen as a product

1. **Fixed (F-231):** a step can be recorded: `POST /admin/timeline/{targetType}/{targetId}/nodes` with `kind`, `type` and an optional `note` of at most 1000 characters answers 201 with the node as the read shows it. It needs the target's confirm permission (403), the record in the acting organisation (404 `timeline.target_not_found`) and a declared kind (409 `timeline.kind_not_declared`); it writes the audit row `timeline_node.record`. The step then appears in the read and, where its kind is confirmable, can be confirmed.
2. **Fixed (F-311):** `confirmTimelineNode` claims the node with `updateMany` on `{ id, confirmedAt: null }`, so the second of two confirmations at once
   is 409 `timeline.already_confirmed` and the first name stands (`src/services/timeline/timeline.service.ts`).
3. **Fixed (F-591):** docs/endpoints/scenarios/admin-timeline/POST_admin_timeline_nodes_nodeId_confirm.md now says reading and confirming are separate
   rights (the `:author` capabilities read and cannot confirm) and that an entry's node is confirmed with `content.*.publish`, as
   src/services/timeline/registry.ts declares. The `:author` capabilities are of `UNASSIGNED_BY_DEFAULT`: a holder of `instance:manage` may
   grant them ([roles](roles.md), Fixed 3).
4. **Fixed (F-592):** `notifySubject` renders a guest's step in the instance's default language (`getDefaultLocale`), a customer's in their
   own (`src/services/timeline/timeline.service.ts`).
5. **Fixed (F-312):** the dedupe key of `timeline.node_confirmed` is `timeline-confirm:<nodeId>`: each node is its own letter
   (`src/services/timeline/timeline.service.ts`).
6. No unconfirm, and no note with a confirmation ("two pages missing") (checked).

Open questions: should the order desk's own steps write nodes by themselves, or only a person through `POST .../nodes` and projects'
modules?

## Operations told here

| Operation                                            | Journey | Scenario document                                                                                     |
| ---------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `GET /admin/timeline/{targetType}/{targetId}`        | J1      | [scenario](../../endpoints/scenarios/admin-timeline/GET_admin_timeline_targetType_targetId.md)        |
| `POST /admin/timeline/nodes/{nodeId}/confirm`        | J2      | [scenario](../../endpoints/scenarios/admin-timeline/POST_admin_timeline_nodes_nodeId_confirm.md)      |
| `POST /admin/timeline/{targetType}/{targetId}/nodes` | J1      | [scenario](../../endpoints/scenarios/admin-timeline/POST_admin_timeline_targetType_targetId_nodes.md) |
