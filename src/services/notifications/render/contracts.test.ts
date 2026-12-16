import { describe, expect, it } from "vitest";
import {
  SMS_BODY_BUDGET,
  TRUNCATION_MARK,
  truncateToBudget,
  CONTRACT_FOR_KIND,
} from "./contracts.js";
import { renderForContract, RenderContractError } from "./for-contract.js";

describe("render contracts (M41 T41.1c)", () => {
  describe("the free-text SMS budget", () => {
    it("leaves a body inside the budget exactly as it is", () => {
      const body = "x".repeat(SMS_BODY_BUDGET);
      expect(truncateToBudget(body)).toEqual({ text: body, truncated: false });
    });

    it("truncates to EXACTLY the budget and says it did (AC4)", () => {
      // The documented rule: cut to `budget - 1` and append one ellipsis, so
      // the result is exactly `budget` characters and visibly incomplete
      // rather than plausibly complete. A provider-side rejection is never the
      // mechanism.
      const { text, truncated } = truncateToBudget("y".repeat(SMS_BODY_BUDGET + 50));
      expect(truncated).toBe(true);
      expect([...text]).toHaveLength(SMS_BODY_BUDGET);
      expect(text.endsWith(TRUNCATION_MARK)).toBe(true);
    });

    it("counts CODE POINTS, so a body of emoji is not cut mid-pair", () => {
      const { text } = truncateToBudget("🙂".repeat(SMS_BODY_BUDGET + 10), 10);
      expect([...text]).toHaveLength(10);
      // A surrogate half would render as a replacement character; every code
      // point here is either the emoji or the ellipsis.
      expect([...text].every((point) => point === "🙂" || point === TRUNCATION_MARK)).toBe(true);
    });
  });

  describe("each shape gets its own rules (AC7)", () => {
    const template = { subject: "Order {{n}}", body: "<p>Hi {{who}}, it is {{n}}.</p>" };
    const context = { n: "A-1", who: "O'Brien & Sons" };

    it("escapes into the email HTML body, as it always did", () => {
      const message = renderForContract(template, context, {
        contract: "email",
        to: "a@b.co",
      });
      expect(message.shape).toBe("email");
      if (message.shape !== "email") throw new Error("unreachable");
      expect(message.html).toContain("O&#39;Brien &amp; Sons");
      expect(message.subject).toBe("Order A-1");
    });

    it("does NOT escape into a plain text body — an apostrophe is an apostrophe", () => {
      // The failure this guards: HTML-escaping a value bound for an SMS turns
      // an apostrophe into `&#39;` in somebody's text message.
      const message = renderForContract(template, context, { contract: "text", to: "+441234567" });
      if (message.shape !== "text") throw new Error("unreachable");
      expect(message.text).toBe("Hi O'Brien & Sons, it is A-1.");
      expect(message.text).not.toContain("&#39;");
      expect(message.text).not.toContain("<p>");
    });

    it("gives push and inbox a title and a flattened body", () => {
      for (const contract of ["push", "inbox"] as const) {
        const message = renderForContract(template, context, { contract, to: "user_1" });
        if (message.shape !== contract) throw new Error("unreachable");
        expect(message.title).toBe("Order A-1");
        expect(message.body).toBe("Hi O'Brien & Sons, it is A-1.");
      }
    });
  });

  describe("the pattern contract produces NO body at all (AC2)", () => {
    it("carries the locale's reference and the arguments, in order", () => {
      const message = renderForContract(
        {
          subject: "unused",
          body: "unused",
          patternRef: "fa-otp-4471",
          patternArgs: ["code", "minutes"],
        },
        { code: "928145", minutes: "10" },
        { contract: "pattern", to: "+989121234567" },
      );
      expect(message).toEqual({
        shape: "pattern",
        to: "+989121234567",
        patternRef: "fa-otp-4471",
        args: ["928145", "10"],
      });
      // The whole point: there is no rendered text anywhere in the message.
      expect(JSON.stringify(message)).not.toContain("unused");
    });

    it("substitutes an empty string for a variable the context did not carry", () => {
      // Positional arguments: dropping one would shift every argument after it
      // and the gateway would fill the wrong slot in an approved template.
      const message = renderForContract(
        { subject: "s", body: "b", patternRef: "p1", patternArgs: ["a", "missing", "c"] },
        { a: "1", c: "3" },
        { contract: "pattern", to: "+1" },
      );
      if (message.shape !== "pattern") throw new Error("unreachable");
      expect(message.args).toEqual(["1", "", "3"]);
    });

    it("refuses to render when this locale has no provider-side reference", () => {
      expect(() =>
        renderForContract(
          { subject: "s", body: "b", patternRef: null, patternArgs: [] },
          {},
          {
            contract: "pattern",
            to: "+1",
          },
        ),
      ).toThrow(RenderContractError);
    });
  });

  it("maps each kind to the contracts it may be authored in", () => {
    expect(CONTRACT_FOR_KIND.email).toEqual(["email"]);
    expect(CONTRACT_FOR_KIND.inbox).toEqual(["inbox"]);
    // SMS is the one kind with two: a gateway is free-text OR pattern-approved,
    // and which it is belongs to the provider rather than to the kind.
    expect(CONTRACT_FOR_KIND.sms).toEqual(["text", "pattern"]);
    expect(CONTRACT_FOR_KIND.push).toEqual(["push"]);
  });
});
