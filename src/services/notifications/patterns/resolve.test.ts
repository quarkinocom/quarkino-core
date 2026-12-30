import { describe, expect, it } from "vitest";
import {
  messageForChannel,
  patternMessage,
  readPatternParams,
  type RoutePatterns,
} from "./resolve.js";
import type { ChannelMessage, PatternChannelMessage } from "../render/contracts.js";

/**
 * Which message one channel sends, by the form its event takes (M80 T80.10).
 * The one function the worker asks, so each row of the table is a row here.
 */

const TEXT: ChannelMessage = {
  shape: "text",
  to: "+989121234567",
  text: "hello",
  truncated: false,
};
const BOUND: PatternChannelMessage = {
  shape: "pattern",
  to: "+989121234567",
  patternRef: "apv2ulg289",
  args: ["48213"],
  values: { "verification-code": "48213" },
};

const patternGateway = { renderContract: "text", patterns: { params: "named" } };
const plainGateway = { renderContract: "text" };

const route = (form: RoutePatterns["form"], bound: boolean): RoutePatterns => ({
  form,
  byChannel: bound ? { ch1: BOUND } : {},
});

describe("what a channel sends", () => {
  it("a gateway with no notion of a pattern sends the text, whatever the form", () => {
    for (const form of ["pattern", "text", "either"] as const) {
      expect(messageForChannel(plainGateway, "ch1", { text: TEXT }, route(form, true))).toEqual({
        message: TEXT,
      });
    }
    expect(messageForChannel(plainGateway, "ch1", { text: TEXT }, undefined)).toEqual({
      message: TEXT,
    });
  });

  it("`pattern` is the pattern, or nothing: never free text in its place", () => {
    expect(
      messageForChannel(patternGateway, "ch1", { text: TEXT }, route("pattern", true)),
    ).toEqual({ message: BOUND });
    const refused = messageForChannel(
      patternGateway,
      "ch1",
      { text: TEXT },
      route("pattern", false),
    );
    expect(refused).toEqual({
      refused: "this event is sent as a pattern and none is bound on this channel",
    });
  });

  it("`text` is the text even where a pattern is bound", () => {
    expect(messageForChannel(patternGateway, "ch1", { text: TEXT }, route("text", true))).toEqual({
      message: TEXT,
    });
  });

  it("`either` is the pattern where one is bound, else the text", () => {
    expect(messageForChannel(patternGateway, "ch1", { text: TEXT }, route("either", true))).toEqual(
      {
        message: BOUND,
      },
    );
    expect(
      messageForChannel(patternGateway, "ch1", { text: TEXT }, route("either", false)),
    ).toEqual({ message: TEXT });
  });

  it("a pattern bound on another channel is not this channel's", () => {
    expect(
      messageForChannel(patternGateway, "ch2", { text: TEXT }, route("pattern", true)),
    ).toHaveProperty("refused");
  });

  it("says so when nothing was rendered for the gateway's contract", () => {
    expect(messageForChannel(plainGateway, "ch1", {}, undefined)).toEqual({
      refused: "nothing rendered for the text contract",
    });
  });
});

describe("a binding makes a message of an event's variables", () => {
  it("feeds each gateway parameter from its event variable, by name and in order", () => {
    const message = patternMessage(
      "+989121234567",
      "apv2ulg289",
      [
        { param: "name", variable: "firstName" },
        { param: "verification-code", variable: "code" },
      ],
      { firstName: "Sara", code: "48213", expiresAt: "in 2 minutes" },
    );
    expect(message).toEqual({
      shape: "pattern",
      to: "+989121234567",
      patternRef: "apv2ulg289",
      args: ["Sara", "48213"],
      values: { name: "Sara", "verification-code": "48213" },
    });
    // No text is produced at all: the words are the gateway's.
    expect(message).not.toHaveProperty("text");
  });

  it("🔴 never sends an empty value: a gateway may refuse the whole text for one", () => {
    const params = [
      { param: "name", variable: "firstName" },
      { param: "note", variable: "refundNote" },
    ];
    expect(patternMessage("+1", "p", params, { refundNote: " " })).toMatchObject({
      args: ["-", "-"],
      values: { name: "-", note: "-" },
    });
  });

  it("reads a stored list defensively", () => {
    expect(readPatternParams(null)).toEqual([]);
    expect(readPatternParams([{ param: "a", variable: "b" }, { param: 1 }, "x"])).toEqual([
      { param: "a", variable: "b" },
    ]);
  });
});
