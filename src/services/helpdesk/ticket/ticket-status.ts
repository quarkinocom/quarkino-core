/**
 * The ticket's status machine (D-011 §4.3, `ticketing-technical.md` §6.1–6.2
 * and §8; #182 C4). Pure: no I/O, no clock. `applyTicketEvent` in
 * `ticket.service.ts` writes what this decides.
 *
 * Three outcomes, kept apart on purpose:
 *
 * - `change`: the event moves the ticket; `t` says where and which times to write.
 * - `same`: the event is allowed and leaves the status where it is (an
 *   operator acting on an open ticket, a requester replying to one).
 * - `refused`: the event does not apply to a ticket in this status (a
 *   requester replying to a closed ticket, the auto-close sweep finding a
 *   ticket that is no longer solved). The caller decides what that means:
 *   C6 opens a follow-up, a sweep skips the row.
 *
 * CLOSED is terminal: only `agent_acted` is accepted there, as `same`
 * (looking at an old ticket is not an error); every event that would move it,
 * or reply on it, is refused.
 */

export type TicketStatus = "NEW" | "OPEN" | "PENDING" | "ON_HOLD" | "SOLVED" | "CLOSED";

/** The statuses an operator may set by hand. CLOSED is reached only by the sweep. */
export type SettableStatus = "OPEN" | "PENDING" | "ON_HOLD" | "SOLVED";

export type TicketEvent =
  /** Any operator action on the conversation. */
  | { type: "agent_acted" }
  /** A public reply by an operator, optionally setting the status with it. */
  | { type: "agent_replied"; setStatus?: SettableStatus }
  | { type: "requester_replied" }
  | { type: "set"; to: SettableStatus }
  /** The requester marks their own ticket solved. */
  | { type: "requester_solved" }
  /** PENDING for too long. */
  | { type: "auto_solve" }
  /** SOLVED for too long. */
  | { type: "auto_close" };

export interface Transition {
  to: TicketStatus;
  /** SOLVED → OPEN by the requester: `reopenCount` + 1. */
  reopened: boolean;
  solvedAt: "set" | "clear" | "keep";
  closedAt: "set" | "keep";
}

export type StatusOutcome =
  { kind: "change"; t: Transition } | { kind: "same" } | { kind: "refused" };

const SAME: StatusOutcome = Object.freeze({ kind: "same" });
const REFUSED: StatusOutcome = Object.freeze({ kind: "refused" });

/** A move from `from` to `to`, with the times that follow from it. */
function move(from: TicketStatus, to: TicketStatus, reopened = false): StatusOutcome {
  if (from === to) return SAME;
  return {
    kind: "change",
    t: {
      to,
      reopened,
      // Set on entering SOLVED; cleared on leaving it for an open status;
      // kept on SOLVED → CLOSED, which is when it was solved.
      solvedAt: to === "SOLVED" ? "set" : from === "SOLVED" && to !== "CLOSED" ? "clear" : "keep",
      closedAt: to === "CLOSED" ? "set" : "keep",
    },
  };
}

export function nextStatus(from: TicketStatus, e: TicketEvent): StatusOutcome {
  if (from === "CLOSED") return e.type === "agent_acted" ? SAME : REFUSED;
  switch (e.type) {
    case "agent_acted":
      return from === "NEW" ? move(from, "OPEN") : SAME;
    case "agent_replied":
      if (e.setStatus !== undefined) return move(from, e.setStatus);
      return from === "NEW" ? move(from, "OPEN") : SAME;
    case "requester_replied":
      if (from === "SOLVED") return move(from, "OPEN", true);
      if (from === "PENDING" || from === "ON_HOLD") return move(from, "OPEN");
      return SAME;
    case "set":
      return move(from, e.to);
    case "requester_solved":
      return move(from, "SOLVED");
    case "auto_solve":
      return from === "PENDING" ? move(from, "SOLVED") : REFUSED;
    case "auto_close":
      return from === "SOLVED" ? move(from, "CLOSED") : REFUSED;
  }
}
