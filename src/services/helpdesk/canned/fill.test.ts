import { describe, expect, it } from "vitest";
import { fillCannedReply, type CannedFillContext } from "./fill.js";

/** The canned reply's placeholders (#182 C11): pure, table-tested. */

const full: CannedFillContext = {
  "requester.name": "Sara",
  "agent.name": "Reza Ahmadi",
  "conversation.number": "42",
};
const empty: CannedFillContext = {
  "requester.name": null,
  "agent.name": null,
  "conversation.number": null,
};

describe("fillCannedReply", () => {
  it.each([
    ["Hello {{requester.name}}", full, "Hello Sara"],
    ["{{ agent.name }} on #{{conversation.number}}", full, "Reza Ahmadi on #42"],
    ["Hello {{requester.name}},", empty, "Hello ,"],
    ["Keep {{requester.email}} and {{ticket}}", full, "Keep {{requester.email}} and {{ticket}}"],
    ["{{requester.name}}{{requester.name}}", full, "SaraSara"],
    ["no placeholders", full, "no placeholders"],
    ["<b>{{requester.name}}</b>", { ...full, "requester.name": "<i>x</i>" }, "<b><i>x</i></b>"],
    ["{{Requester.Name}}", full, "{{Requester.Name}}"],
  ])("%s → %s", (text, context, expected) => {
    expect(fillCannedReply(text, context)).toBe(expected);
  });

  it("a value that looks like a placeholder is not filled again", () => {
    expect(
      fillCannedReply("{{requester.name}}", { ...full, "requester.name": "{{agent.name}}" }),
    ).toBe("{{agent.name}}");
  });
});
