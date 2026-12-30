# Order workflow

The graph that every order moves along: the states, the allowed moves, and what each move does (take stock, send mail, refund). It is data, so an owner can add "at the workshop" between "paid" and "handed to courier" without a developer, and it is guarded, because one wrong edge can strand every order of the shop.

## Who, and what must be true first

- **Changing a state or a move is only for an operator who speaks for the instance (#222):** acting in its own organisation, or holding the permission for every one. Anyone else is 403 `organization.instance_only`; reading stays open.
- **Reading**: `order_workflow.view`. **Changing**: `order_workflow.config`, part of `settings:manage`.
- Switch `checkout`. One graph for the whole instance, not one per organisation, though every organisation's orders walk it.
- A graph exists from the first boot: the nine seeded states of the [README](README.md).
- The API process that made the change sees it at once; every other process, the worker included, within 30 seconds [src/services/order/workflow/workflow.service.ts].

## The map

```mermaid
stateDiagram-v2
  [*] --> draft
  [*] --> pending_payment : shop checkout
  draft --> pending_payment : finalise_draft
  draft --> cancelled : abandon_draft
  pending_payment --> paid : settle_payment (never by hand)
  pending_payment --> cancelled : cancel_unpaid (48 h)
  paid --> handed_to_courier : hand_to_courier
  paid --> cancelled : cancel_paid (refunds first)
  paid --> refunded : refund
  handed_to_courier --> shipped
  shipped --> out_for_delivery
  out_for_delivery --> delivered
  delivered --> [*]
  refunded --> [*]
```

## Journeys

### J1. The owner looks at what an order can do

**Where they are.** "Settings, order workflow". Empty until the read returns.

1. `GET /admin/order-workflow/` → `version`, every state with its name in the viewer's language (`label`; `name` is what an edit changes) and its flags and in how many places it is the start or the end, every move with its name in the viewer's language (`localizedLabel`; one an operator wrote stays as written, with a null `labelKey`), its guards and its three lists of effects, the **registry** of effects with their descriptions, and `problems`, a list of what is wrong with the graph as stored: each a `code`, its `detail` (the state or move it is about), and the problem told in the viewer's language (`message`, its key `messageKey`), which the screen shows as it is (#221). Every write answers the same `problems`.
2. The screen draws the graph, names seeded states in the viewer's language through `nameKey`, and custom ones with the typed `name`.
3. The registry fills the pickers of the move editor: four kinds, guard, pre, effect, post. A guard reads and may refuse. A pre effect talks to the outside (the gateway) before anything is written. An effect runs in the same transaction as the move. A post effect runs afterwards.

**Result.** Nothing changed.

**If, and else.**

| What is different                               | Answer                    | What the person sees                                         | What next                                                     |
| ----------------------------------------------- | ------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| Only `order_workflow.view`                      | 200                       | The graph, with no editing                                   | Ask for `settings:manage`                                     |
| No permission                                   | 403                       | The screen should not be in the menu                         | —                                                             |
| `problems` is not empty                         | 200                       | A banner; the orders keep moving on the old edges            | Fix the edge named                                            |
| A stored effect belongs to a module that is off | The server does not start | No panel at all [src/services/order/workflow/stored-keys.ts] | **Dead end** in the panel: turn the module on from the server |
| Session ended                                   | 401                       | Sign in again                                                | Nothing was typed, nothing is lost                            |

**What else changes.** Nothing. **Order and time.** The screen may be up to 30 seconds old if another process answered. **Can it be taken back.** Nothing to take back.

### J2. The owner adds "at the workshop" between paid and the courier

**Where they are.** The workflow page, "New state".

1. They type a key, a name, choose a category, a colour and flags. `PUT /admin/order-workflow/states` with the whole state → 200 with the new graph. **It replaces, it does not merge**: a flag left out of the body goes back to its default (`customerVisible` and, on a move, `allowAdmin` default to true). The form must send every field it was given; the names the read adds (`label`, `localizedLabel`, `labelKey`) are taken and ignored. A built-in state that is renamed shows the new name here at once; a customer goes on reading the built-in word while `nameKey` is kept, so a rename sends `nameKey: null`.
2. The new state hangs in the air. That is allowed, so that the next step is possible.
3. `PUT /admin/order-workflow/transitions`, key `to_workshop`, from `paid` to `at_workshop`, with a label and the notification wanted: `post.notify:order.handed_to_courier` style references name an event after the colon. → 200.
4. A second move from `at_workshop` to `handed_to_courier`.
5. They keep or delete the old direct move ([J4](#j4-the-owner-removes-a-move-or-a-state)).

**Result.** Within 30 seconds an order in `paid` may be moved to "at the workshop", and the list can be filtered by it. Orders already past it are not touched.

**If, and else.**

| What is different                                                    | Answer                                                                | What the person sees                                                               | What next                                       |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------- |
| Key with capitals or spaces                                          | 400 from the schema, or 422 `order_workflow.invalid_key`              | The field is marked                                                                | Retype                                          |
| Unknown category                                                     | 400, or 422 `order_workflow.invalid_category`                         | —                                                                                  | Pick from the list                              |
| The move names a state that is not there                             | 404 `order_workflow.state_not_found`                                  | —                                                                                  | Make the state first                            |
| An effect nobody registered                                          | 422 `order_workflow.unknown_effect`, naming it                        | —                                                                                  | Pick from the registry                          |
| A `post.notify` naming an event nobody sends                         | 422 `order_workflow.unknown_event`, on the column that holds it       | —                                                                                  | Pick an event the instance sends                |
| The `refund` move, whose `postEffectKeys` name no `post.notify`      | 200, and nothing there says so                                        | The buyer is told by `order.refunded`, from the code, if a route of it is on (#69) | A `post.notify:` put on the move replaces it    |
| An effect in the wrong list (a pre effect under effects)             | 422 `order_workflow.effect_wrong_kind`, naming the list it belongs in | —                                                                                  | Move it                                         |
| A capability that does not exist                                     | 422 `order_workflow.unknown_capability`                               | —                                                                                  | —                                               |
| Second move between the same two states                              | 409 `order_workflow.duplicate_edge`                                   | —                                                                                  | Edit the first; one pair of states has one move |
| A state of category refunded without `pre.refund_payment` on its way | 422 `order_workflow.unbacked_meaning`                                 | "Refunded" would be a lie                                                          | Add the effect                                  |
| A move from unpaid to paid without `effect.mark_paid`                | 422 `order_workflow.unbacked_meaning`                                 | —                                                                                  | Add it                                          |
| Two owners at once                                                   | 200 and 200                                                           | The second save wins, whole; the version in the read is not checked                | Read again after saving                         |
| Second click                                                         | 200, the same state                                                   | One state                                                                          | —                                               |

**What else changes.** Audit `OrderWorkflowChange` with the key only, not what it was before. The version counter. No mail and no domain event of its own.

**Order and time.** An order that is being moved while the edge changes finishes on the graph it read. Orders do not migrate.

**Can it be taken back.** Edit again or delete. The audit row does not let you put the old flags back.

### J3. The owner changes how long an unpaid order waits

**Where they are.** The move `cancel_unpaid`, whose timer says 48 hours.

1. They set the minutes to 1 440 and save the whole move: `PUT /admin/order-workflow/transitions`.
2. The sweep runs every 60 seconds, moves up to 50 orders per timed move, oldest `updatedAt` first, reading on past the ones whose guard refuses (up to 2 000 per move), and makes the move as the system with `confirm: true` [src/services/order/workflow/auto-transition.service.ts].

**Result.** Orders untouched for a day are cancelled at the next minute, **including those which were written yesterday under the old promise**.

**If, and else.**

| What is different                         | Answer                                                    | What the person sees                              | What next                                      |
| ----------------------------------------- | --------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------- |
| Timer empty                               | 200                                                       | No sweep for that move                            | Orders wait for ever, with their pieces        |
| Somebody edited the order in the meantime | —                                                         | The clock starts again: it reads `updatedAt`      | —                                              |
| The customer paid a second before         | The guard refuses, nothing moves                          | The order is paid                                 | Normal                                         |
| More than 50 orders that always refuse    | Read past, up to 2 000 per move; the rest are still moved | Nothing; a debug line in the log for each refusal | Over 2 000 refusing orders the rest still wait |
| `checkout` is off                         | The sweep is skipped                                      | Unpaid orders wait                                | They go at once when it is back                |

**What else changes.** Each cancelled order: pieces, slot, wallet hold and code given back, mail `order.cancelled` to the customer, an event line "Automatic: …".

**Order and time.** Payment and sweep race on the state: the move claims `stateKey`, one wins, the loser gets 409 `order.state_moved`. **Can it be taken back.** The timer, yes; a cancelled order, no.

### J4. The owner removes a move or a state

**Where they are.** The workflow page, with a state nobody needs.

1. `DELETE /admin/order-workflow/transitions/{key}` → 200 with the graph. Orders in the from-state lose that button.
2. `DELETE /admin/order-workflow/states/{key}` → 200; the moves into and out of it go with it.

**Result.** Gone, at once for this process.

**If, and else.**

| What is different                                                    | Answer                                                                          | What the person sees    | What next                                                                      |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------ |
| Unknown state, unknown move                                          | 404 `order_workflow.state_not_found`, 404 `order_workflow.transition_not_found` | —                       | Read again                                                                     |
| Any order is **in** the state, finished ones included                | 409 `order_workflow.state_in_use` with the number                               | "4 120 orders"          | **Dead end** for a terminal state: orders never leave it. Hide it in the panel |
| The removal would leave another state out of reach                   | 409 `order_workflow.unreachable_state`                                          | —                       | Add a path, then remove                                                        |
| It was the only initial state, or there would be two                 | 409 `order_workflow.no_initial_state` / `multiple_initial_states`               | —                       | Choose another first; setting `isInitial` on one clears the others             |
| `abandon_draft` or `finalise_draft` is removed, or pointed elsewhere | 409 `order_workflow.draft_move_required` (#348)                                 | "Drafts need this move" | Leave it; its label and effects may change                                     |
| Second click                                                         | 404                                                                             | —                       | Nothing                                                                        |

**What else changes.** Audit. Orders in a state that is later removed by other means answer 409 `order.state_retired` to every move.

**Order and time.** A state check and an order entering it at the same moment: the check counts first, then deletes, and the state on an order is a plain text column, so an order that enters between the two is left in a state that no longer exists (409 `order.state_retired` to every later move) [src/services/order/workflow/workflow-admin.service.ts].

**Can it be taken back.** By making it again with the same key; the moves must be rebuilt by hand.

## Seen as a product

1. **Fixed (F-201):** a move saved with `post.notify:` (or `post.notify_ops:`) and an event that does not exist is refused at save with 422 `order_workflow.unknown_event`, the column named (src/services/order/workflow/workflow-admin.service.ts). The save asks the boot's own check (`storedKeyFindings`, src/services/order/workflow/stored-keys.ts:70), so the two cannot drift, and the next boot is no longer taken down by one typo in the panel.
2. **Fixed (F-512):** the timed sweep pages past the orders whose guard refuses, reading up to 2 000 per move until it has moved 50, so fifty refusing orders no longer hide the rest (`runDueAutoTransitions`, src/services/order/workflow/auto-transition.service.ts; `findOrdersDueForAutoTransition`, src/repositories/order/order-workflow.repository.ts).
3. **Fixed (F-202):** deleting the move `abandon_draft` no longer stops the expiry run: a draft that cannot be abandoned is logged (`an expired draft could not be abandoned`) and the loop goes on, so the other drafts are abandoned and the holds and warnings in the same job are still released. The draft stays in `draft` until the move is back. **Fixed (#348):** the editor no longer lets either of a draft's two moves be deleted or pointed elsewhere.
4. **Fixed (F-638):** `docs/order-workflow.md` now describes the `draft` state and its two moves, `finalise_draft` and `abandon_draft`, with who may take each and what they do (its section "The draft state").
5. The audit row has no before and after. For the graph that decides when money moves, that is the first thing a dispute will ask.
6. No check of the version sent by the editor: last write wins silently. The number is already in the read.
7. A full replace with permissive defaults (`customerVisible`, `allowAdmin` true) means an API caller who forgets a flag opens something. Decide: refuse an incomplete body.
8. An orders count per state on the read would let the screen warn before the 409.
9. One graph for all organisations: a holding company with two shops cannot have two processes. That is intended, and one of the shops can no longer change it for both (#222).

## Operations told here

| Operation                                        | Journey | Scenario document                                                                                 |
| ------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------------- |
| `GET /admin/order-workflow/`                     | J1      | [scenario](../../endpoints/scenarios/admin-orders/GET_admin_order_workflow.md)                    |
| `PUT /admin/order-workflow/transitions`          | J2, J3  | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_order_workflow_transitions.md)        |
| `PUT /admin/order-workflow/states`               | J2      | [scenario](../../endpoints/scenarios/admin-orders/PUT_admin_order_workflow_states.md)             |
| `DELETE /admin/order-workflow/transitions/{key}` | J4      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_order_workflow_transitions_key.md) |
| `DELETE /admin/order-workflow/states/{key}`      | J4      | [scenario](../../endpoints/scenarios/admin-orders/DELETE_admin_order_workflow_states_key.md)      |
