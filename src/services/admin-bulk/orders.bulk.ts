import { BadRequestError } from "../../utils/app-error.js";
import {
  advanceOrderStatus,
  assertBatchGivesNoMoneyBack,
  checkAdvanceOrder,
} from "../order/order-admin.service.js";
import { loadOrderWorkflow } from "../order/workflow/workflow.service.js";
import type { OrderWorkflow } from "../order/workflow/types.js";
import { defineBulkAction, NOTE_PARAM } from "./define.js";
import type { BulkActionDefinition } from "./types.js";

/**
 * Order bulk actions. `advance` moves each selected order to a single target
 * state — orders not currently at a state that leads there fail individually
 * (409). The per-order customer email is SUPPRESSED (D1): a batch must not send
 * N emails; the single-order path still notifies.
 *
 * Since M29 T29.13 the valid targets are the workflow's states rather than a
 * closed enum, so an owner's own state is bulk-advanceable the moment they
 * create it. All but a refund: money leaves for good, so it is given back one
 * order at a time (#348).
 */
/**
 * The states a selection may be moved to by hand (#349): those a move of the
 * workflow that an operator may choose (`allowAdmin`) leads to. "Paid" is the
 * payment's to say, and a draft is finalised or abandoned at the order desk, so
 * a move out of an entry state counts for nothing here. Not a refund either: it
 * is one order at a time, from its own page (#348). Nor a move that asks for a
 * confirmation, which a batch cannot give (#358): every order of it was refused.
 */
function targetsOf(workflow: OrderWorkflow): string[] {
  const byHand = new Set(
    workflow.transitions
      .filter(
        (move) =>
          move.allowAdmin &&
          !move.guardKeys.includes("guard.customer_confirmed") &&
          !workflow.stateByKey.get(move.fromKey)?.isEntry,
      )
      .map((move) => move.toKey),
  );
  return workflow.states
    .filter((state) => byHand.has(state.key) && state.category !== "REFUNDED")
    .map((state) => state.key);
}

export const ordersBulkActions: BulkActionDefinition[] = [
  defineBulkAction({
    resource: "orders",
    action: "advance",
    label: "Advance fulfillment stage",
    capability: "orders:manage",
    feature: "checkout",
    params: [
      {
        key: "status",
        type: "string",
        required: true,
        description: "The key of the workflow state every selected order moves to.",
        values: async () => targetsOf(await loadOrderWorkflow()),
      },
      NOTE_PARAM,
    ],
    parseParams: async (params) => {
      if (typeof params.status !== "string") {
        throw new BadRequestError({ messageKey: "admin.params_status_must_be_a_valid" });
      }
      const workflow = await loadOrderWorkflow();
      const target = workflow.stateByKey.get(params.status);
      if (!target) {
        throw new BadRequestError({ messageKey: "admin.params_status_must_be_a_valid" });
      }
      if (target.category === "REFUNDED") {
        throw new BadRequestError({ messageKey: "order.refund_one_at_a_time" });
      }
    },
    check: async (id, params, ctx) => {
      await assertBatchGivesNoMoneyBack(id, params.status as string, {
        organizationId: ctx.organizationId,
        orgScope: "own_org",
      });
      await checkAdvanceOrder(
        id,
        {
          status: params.status as string,
          ...(typeof params.note === "string" ? { note: params.note } : {}),
        },
        { organizationId: ctx.organizationId, orgScope: "own_org" },
        { kind: "admin", adminUserId: ctx.actorId, capabilities: ctx.capabilities },
      );
    },
    run: async (id, params, ctx) => {
      await assertBatchGivesNoMoneyBack(id, params.status as string, {
        organizationId: ctx.organizationId,
        orgScope: "own_org",
      });
      await advanceOrderStatus(
        id,
        {
          status: params.status as string,
          ...(typeof params.note === "string" ? { note: params.note } : {}),
        },
        // The pre-flight already refused a selection this actor may not see;
        // the ids still come from the request, so this narrows again.
        { organizationId: ctx.organizationId, orgScope: "own_org" },
        {
          notifyUser: false,
          // 🔒 A NAMED actor (#987). This passed none, and `advanceOrderStatus`
          // defaulted to `{ kind: "system" }` — the actor `permitted()` grants
          // every transition to. Both the id and the target state come from the
          // request here, so a bulk advance to `paid` drove `settle_payment`
          // (`allowAdmin: false`, so that no admin route may declare an order
          // paid by hand) with its stock commit and coupon count behind it.
          //
          // `admin` and not `operator`: a bulk advance HAND-PICKS the
          // destination off the workflow's own list of states, which is exactly
          // what `allowAdmin` answers. The single-order route it delegates to
          // has said `admin` since #930; this is the same act in a loop.
          actor: {
            kind: "admin",
            adminUserId: ctx.actorId,
            capabilities: ctx.capabilities,
          },
        },
      );
    },
  }),
];
