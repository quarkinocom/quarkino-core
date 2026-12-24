import { describe, expect, it } from "vitest";
import {
  nextChatState,
  type ChatEndedBy,
  type ChatEvent,
  type ChatState,
  type ChatStateOutcome,
} from "../../src/services/helpdesk/chat/chat-state.js";

/**
 * The chat session's machine (#183 D1), every state against every event. The
 * expected outcome of each cell is written out by hand from the design
 * (D-011 §4.4, livechat-technical §2.1), never derived from the code.
 */

const STATES: readonly ChatState[] = ["QUEUED", "OFFERED", "ACTIVE", "ENDED"];

const EVENTS: Record<string, ChatEvent> = {
  offer: { type: "offer" },
  decline: { type: "decline" },
  accept: { type: "accept" },
  assign: { type: "assign" },
  requeue: { type: "requeue" },
  "end:requester": { type: "end", by: "requester" },
  "end:agent": { type: "end", by: "agent" },
  "end:idle": { type: "end", by: "idle" },
  "end:system": { type: "end", by: "system" },
  "end:converted": { type: "end", by: "converted" },
};

const R: ChatStateOutcome = { kind: "refused" };
const S: ChatStateOutcome = { kind: "same" };
const ended = (by: ChatEndedBy, agent: "keep" | "clear"): ChatStateOutcome => ({
  kind: "change",
  t: { to: "ENDED", agent, stamp: "endedAt", endedBy: by },
});

const TABLE: Record<ChatState, Record<keyof typeof EVENTS, ChatStateOutcome>> = {
  QUEUED: {
    offer: { kind: "change", t: { to: "OFFERED", agent: "set", stamp: "offeredAt" } },
    decline: R,
    accept: R,
    assign: { kind: "change", t: { to: "ACTIVE", agent: "set", stamp: "acceptedAt" } },
    requeue: S,
    "end:requester": ended("requester", "keep"),
    "end:agent": ended("agent", "keep"),
    "end:idle": R,
    "end:system": ended("system", "keep"),
    "end:converted": ended("converted", "keep"),
  },
  OFFERED: {
    offer: R,
    decline: { kind: "change", t: { to: "QUEUED", agent: "clear", stamp: null } },
    accept: { kind: "change", t: { to: "ACTIVE", agent: "keep", stamp: "acceptedAt" } },
    assign: R,
    requeue: R,
    "end:requester": ended("requester", "clear"),
    "end:agent": ended("agent", "clear"),
    "end:idle": R,
    "end:system": ended("system", "clear"),
    "end:converted": ended("converted", "clear"),
  },
  ACTIVE: {
    offer: R,
    decline: R,
    accept: R,
    // A transfer to another agent: still ACTIVE, a new agent to write.
    assign: { kind: "change", t: { to: "ACTIVE", agent: "set", stamp: null } },
    requeue: { kind: "change", t: { to: "QUEUED", agent: "clear", stamp: null } },
    "end:requester": ended("requester", "keep"),
    "end:agent": ended("agent", "keep"),
    "end:idle": ended("idle", "keep"),
    "end:system": ended("system", "keep"),
    "end:converted": ended("converted", "keep"),
  },
  // Terminal: a message after the end opens a new session.
  ENDED: {
    offer: R,
    decline: R,
    accept: R,
    assign: R,
    requeue: R,
    "end:requester": R,
    "end:agent": R,
    "end:idle": R,
    "end:system": R,
    "end:converted": R,
  },
};

describe("the chat session's machine (#183 D1)", () => {
  it("the table covers every state and every event", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...STATES].sort());
    for (const state of STATES) {
      expect(Object.keys(TABLE[state]).sort()).toEqual(Object.keys(EVENTS).sort());
    }
  });

  for (const state of STATES) {
    for (const [name, event] of Object.entries(EVENTS)) {
      it(`${state} × ${name}`, () => {
        expect(nextChatState(state, event)).toEqual(TABLE[state][name]);
      });
    }
  }

  it("never moves a session out of ENDED, and never changes one into a state it cannot hold", () => {
    for (const event of Object.values(EVENTS)) {
      expect(nextChatState("ENDED", event).kind).toBe("refused");
    }
    for (const state of STATES) {
      for (const event of Object.values(EVENTS)) {
        const outcome = nextChatState(state, event);
        if (outcome.kind !== "change") continue;
        // An end says who ended it, and nothing else does.
        expect(outcome.t.endedBy !== undefined).toBe(outcome.t.to === "ENDED");
      }
    }
  });
});
