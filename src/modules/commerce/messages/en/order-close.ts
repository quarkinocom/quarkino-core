/**
 * Closing an order and reopening one (M50 T50.5a, #278).
 *
 * Its own domain file rather than more keys in `order-desk.ts`: closing is an
 * accounting boundary and the desk is a composition surface, and a milestone
 * that adds a file cannot conflict with a milestone that adds another one.
 */
export const enOrderClose = {
  "order_close.already_closed": "This order is already closed.",
  "order_close.not_closed": "This order is not closed, so there is nothing to reopen.",
  "order_close.not_finished":
    "This order is still in progress ({state}), so it cannot be closed yet.",
  "order_close.state_unknown":
    "This order is in a state the workflow no longer knows, so it cannot be closed.",
  "order_close.reopen_reason_required": "Say why this order is being reopened.",
  // Deliberately says what to do about it. An operator meeting this has usually
  // been asked to correct something, and "no" without a route is how a closed
  // order gets corrected in the database instead.
  "order_close.edit_closed":
    "This order is closed and belongs to a settled period. It has to be reopened before anything can be edited.",
} as const;
