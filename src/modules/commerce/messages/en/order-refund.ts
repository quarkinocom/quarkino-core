/**
 * Resolving a refund attempt the gateway never answered (M68 T68.2, #678).
 *
 * Its own domain file rather than more keys in `order-close.ts`: closing is an
 * editing boundary and this is a money decision taken on human evidence, and a
 * milestone that adds a file cannot conflict with a milestone that adds another
 * one.
 *
 * The refusals are worded so an operator can tell them APART, not merely that
 * they were refused. Two rules that reject the same request for different
 * reasons are indistinguishable to a status code, and the one somebody meets
 * most often here is a colleague having got there first.
 */
export const enOrderRefund = {
  "refund_resolution.not_found": "There is no such refund attempt.",
  "refund_resolution.note_required":
    "Say what you found out and where — a refund settled on somebody's word needs the evidence recorded with it.",
  // Names the outcome, because the operator's next question is always "settled
  // as what", and the commonest way to meet this message is a colleague having
  // resolved the same attempt a moment earlier.
  "refund_resolution.already_terminal":
    "This attempt was already settled as {outcome}. Resolving is for a refund nobody heard back about, not a way to restate one that was answered.",
  "refund_resolution.attempt_in_flight":
    "A refund for this is already at the payment provider. Wait for its answer; if none comes, find out what happened to it and resolve that attempt before trying again.",
  "refund_resolution.attempt_unanswered":
    "A refund for this order was sent and never answered. Find out what happened to it and resolve that attempt before refunding again.",
} as const;
