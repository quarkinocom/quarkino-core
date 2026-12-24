import { describe, expect, it } from "vitest";
import {
  nextStatus,
  type StatusOutcome,
  type TicketEvent,
  type TicketStatus,
} from "../../src/services/helpdesk/ticket/ticket-status.js";

/**
 * The ticket's status machine as a full table (#182 C4): every status against
 * every event, with what it must do written out by hand, never derived from
 * the code under test.
 *
 * An expectation is `same`, `refused`, or `TO solvedAt closedAt [reopened]`.
 */

const EVENTS: Record<string, TicketEvent> = {
  agent_acted: { type: "agent_acted" },
  agent_replied: { type: "agent_replied" },
  "agent_replied+OPEN": { type: "agent_replied", setStatus: "OPEN" },
  "agent_replied+PENDING": { type: "agent_replied", setStatus: "PENDING" },
  "agent_replied+ON_HOLD": { type: "agent_replied", setStatus: "ON_HOLD" },
  "agent_replied+SOLVED": { type: "agent_replied", setStatus: "SOLVED" },
  requester_replied: { type: "requester_replied" },
  "set+OPEN": { type: "set", to: "OPEN" },
  "set+PENDING": { type: "set", to: "PENDING" },
  "set+ON_HOLD": { type: "set", to: "ON_HOLD" },
  "set+SOLVED": { type: "set", to: "SOLVED" },
  requester_solved: { type: "requester_solved" },
  auto_solve: { type: "auto_solve" },
  auto_close: { type: "auto_close" },
  requester_erased: { type: "requester_erased" },
};

type Row = Record<keyof typeof EVENTS, string>;

const TABLE: Record<TicketStatus, Row> = {
  NEW: {
    agent_acted: "OPEN keep keep",
    agent_replied: "OPEN keep keep",
    "agent_replied+OPEN": "OPEN keep keep",
    "agent_replied+PENDING": "PENDING keep keep",
    "agent_replied+ON_HOLD": "ON_HOLD keep keep",
    "agent_replied+SOLVED": "SOLVED set keep",
    requester_replied: "same",
    "set+OPEN": "OPEN keep keep",
    "set+PENDING": "PENDING keep keep",
    "set+ON_HOLD": "ON_HOLD keep keep",
    "set+SOLVED": "SOLVED set keep",
    requester_solved: "SOLVED set keep",
    auto_solve: "refused",
    auto_close: "refused",
    requester_erased: "CLOSED keep set",
  },
  OPEN: {
    agent_acted: "same",
    agent_replied: "same",
    "agent_replied+OPEN": "same",
    "agent_replied+PENDING": "PENDING keep keep",
    "agent_replied+ON_HOLD": "ON_HOLD keep keep",
    "agent_replied+SOLVED": "SOLVED set keep",
    requester_replied: "same",
    "set+OPEN": "same",
    "set+PENDING": "PENDING keep keep",
    "set+ON_HOLD": "ON_HOLD keep keep",
    "set+SOLVED": "SOLVED set keep",
    requester_solved: "SOLVED set keep",
    auto_solve: "refused",
    auto_close: "refused",
    requester_erased: "CLOSED keep set",
  },
  PENDING: {
    agent_acted: "same",
    agent_replied: "same",
    "agent_replied+OPEN": "OPEN keep keep",
    "agent_replied+PENDING": "same",
    "agent_replied+ON_HOLD": "ON_HOLD keep keep",
    "agent_replied+SOLVED": "SOLVED set keep",
    requester_replied: "OPEN keep keep",
    "set+OPEN": "OPEN keep keep",
    "set+PENDING": "same",
    "set+ON_HOLD": "ON_HOLD keep keep",
    "set+SOLVED": "SOLVED set keep",
    requester_solved: "SOLVED set keep",
    auto_solve: "SOLVED set keep",
    auto_close: "refused",
    requester_erased: "CLOSED keep set",
  },
  ON_HOLD: {
    agent_acted: "same",
    agent_replied: "same",
    "agent_replied+OPEN": "OPEN keep keep",
    "agent_replied+PENDING": "PENDING keep keep",
    "agent_replied+ON_HOLD": "same",
    "agent_replied+SOLVED": "SOLVED set keep",
    requester_replied: "OPEN keep keep",
    "set+OPEN": "OPEN keep keep",
    "set+PENDING": "PENDING keep keep",
    "set+ON_HOLD": "same",
    "set+SOLVED": "SOLVED set keep",
    requester_solved: "SOLVED set keep",
    auto_solve: "refused",
    auto_close: "refused",
    requester_erased: "CLOSED keep set",
  },
  SOLVED: {
    agent_acted: "same",
    agent_replied: "same",
    // An operator taking it back is not a reopen: that is the requester's.
    "agent_replied+OPEN": "OPEN clear keep",
    "agent_replied+PENDING": "PENDING clear keep",
    "agent_replied+ON_HOLD": "ON_HOLD clear keep",
    "agent_replied+SOLVED": "same",
    requester_replied: "OPEN clear keep reopened",
    "set+OPEN": "OPEN clear keep",
    "set+PENDING": "PENDING clear keep",
    "set+ON_HOLD": "ON_HOLD clear keep",
    "set+SOLVED": "same",
    requester_solved: "same",
    auto_solve: "refused",
    // Solved when it was solved: the time stays.
    auto_close: "CLOSED keep set",
    // Erased: closed from wherever it stands; solved when it was solved.
    requester_erased: "CLOSED keep set",
  },
  // Terminal. What asks for no status changes nothing; what asks for one is refused.
  CLOSED: {
    agent_acted: "same",
    agent_replied: "same",
    "agent_replied+OPEN": "refused",
    "agent_replied+PENDING": "refused",
    "agent_replied+ON_HOLD": "refused",
    "agent_replied+SOLVED": "refused",
    requester_replied: "refused",
    "set+OPEN": "refused",
    "set+PENDING": "refused",
    "set+ON_HOLD": "refused",
    "set+SOLVED": "refused",
    requester_solved: "refused",
    auto_solve: "refused",
    auto_close: "refused",
    requester_erased: "same",
  },
};

function expected(cell: string): StatusOutcome {
  if (cell === "same") return { kind: "same" };
  if (cell === "refused") return { kind: "refused" };
  const [to, solvedAt, closedAt, reopened] = cell.split(" ");
  return {
    kind: "change",
    t: {
      to: to as TicketStatus,
      solvedAt: solvedAt as "set" | "clear" | "keep",
      closedAt: closedAt as "set" | "keep",
      reopened: reopened === "reopened",
    },
  };
}

const STATUSES: TicketStatus[] = ["NEW", "OPEN", "PENDING", "ON_HOLD", "SOLVED", "CLOSED"];

describe("the ticket's status machine", () => {
  it("has a row for every status and a cell for every event", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...STATUSES].sort());
    for (const status of STATUSES) {
      expect(Object.keys(TABLE[status]).sort()).toEqual(Object.keys(EVENTS).sort());
    }
  });

  const cases = STATUSES.flatMap((from) =>
    Object.keys(EVENTS).map((name) => [from, name, TABLE[from][name]!] as const),
  );
  it.each(cases)("%s, %s: %s", (from, name, cell) => {
    expect(nextStatus(from, EVENTS[name]!)).toEqual(expected(cell));
  });

  it("only the requester's reply to a solved ticket is a reopen", () => {
    const reopens = cases.filter(([, , cell]) => cell.endsWith("reopened"));
    expect(reopens.map(([from, name]) => `${from} ${name}`)).toEqual(["SOLVED requester_replied"]);
  });
});
