/**
 * Where a live chat session can go from where it is (D-011 §4.4, #183 D1).
 *
 * Pure: no I/O, no clock. The session service reads the row, asks this, and
 * writes what it answers in the same transaction; the partial unique index
 * "one session not ended per conversation" is the database's half.
 *
 * The edges are `livechat-technical.md` §2.1's, with the architecture's
 * changes: a session has its own table, there is no `ENDED → ACTIVE` edge (a
 * message after the end opens a new session on the same conversation), and a
 * conversion to a ticket ends the session (`converted`). Three readings the
 * diagram leaves open are decided here:
 *
 * - a visitor who leaves while an offer is out ends the session, as one who
 *   leaves the queue does: an offer is the queue with an agent asked;
 * - a transfer to another agent keeps the session ACTIVE and changes its agent,
 *   so it is a `change`, not `same`: the service has an agent to write;
 * - `idle` ends only an ACTIVE session: the idle sweep reads ACTIVE sessions,
 *   and a queued visitor waiting is not idle.
 *
 * Whether the session was `missed` (no public agent message) needs the thread,
 * so the service decides it on the end, not this.
 */

export type ChatState = "QUEUED" | "OFFERED" | "ACTIVE" | "ENDED";

/** Who or what ended a session; the `ended_by` column's vocabulary (a CHECK). */
export type ChatEndedBy = "requester" | "agent" | "idle" | "system" | "converted";

export type ChatEvent =
  /** Routing offers it to one agent (accept mode). */
  | { type: "offer" }
  /** The offered agent declined, or the offer timed out. */
  | { type: "decline" }
  /** The offered agent accepted. */
  | { type: "accept" }
  /** An agent was given it: routing assigned it, an agent claimed it, or it was transferred to one. */
  | { type: "assign" }
  /** Back to the queue: transferred to a department, released, or its agent removed. */
  | { type: "requeue" }
  /** It ended. */
  | { type: "end"; by: ChatEndedBy };

export interface ChatTransition {
  to: ChatState;
  /** What becomes of `agentId`: the event's agent, none, or as it is. */
  agent: "set" | "clear" | "keep";
  /**
   * The time the move stamps. `acceptedAt` is the first time an agent took it,
   * so the service writes it only where it is still null.
   */
  stamp: "offeredAt" | "acceptedAt" | "endedAt" | null;
  /** Set exactly when `to` is ENDED. */
  endedBy?: ChatEndedBy;
}

/** A move, nothing to do, or a move the session cannot make. */
export type ChatStateOutcome =
  { kind: "change"; t: ChatTransition } | { kind: "same" } | { kind: "refused" };

const change = (t: ChatTransition): ChatStateOutcome => ({ kind: "change", t });
const SAME: ChatStateOutcome = Object.freeze({ kind: "same" });
const REFUSED: ChatStateOutcome = Object.freeze({ kind: "refused" });

export function nextChatState(from: ChatState, e: ChatEvent): ChatStateOutcome {
  // Terminal for every event: a new message opens a new session.
  if (from === "ENDED") return REFUSED;

  switch (e.type) {
    case "offer":
      return from === "QUEUED"
        ? change({ to: "OFFERED", agent: "set", stamp: "offeredAt" })
        : REFUSED;
    case "decline":
      return from === "OFFERED" ? change({ to: "QUEUED", agent: "clear", stamp: null }) : REFUSED;
    case "accept":
      return from === "OFFERED"
        ? change({ to: "ACTIVE", agent: "keep", stamp: "acceptedAt" })
        : REFUSED;
    case "assign":
      // From the queue, or from one agent to another. While an offer is out the
      // offer is answered first: two agents are never both told it is theirs.
      if (from === "QUEUED") return change({ to: "ACTIVE", agent: "set", stamp: "acceptedAt" });
      if (from === "ACTIVE") return change({ to: "ACTIVE", agent: "set", stamp: null });
      return REFUSED;
    case "requeue":
      // A queued chat moved to another department stays queued; the service
      // writes the department.
      if (from === "ACTIVE") return change({ to: "QUEUED", agent: "clear", stamp: null });
      if (from === "QUEUED") return SAME;
      return REFUSED;
    case "end":
      if (e.by === "idle" && from !== "ACTIVE") return REFUSED;
      // Who served it is kept after the end; an agent it was only offered to
      // never served it.
      return change({
        to: "ENDED",
        agent: from === "OFFERED" ? "clear" : "keep",
        stamp: "endedAt",
        endedBy: e.by,
      });
  }
}
