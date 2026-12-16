import { describe, expect, it } from "vitest";
import { assertChatButtons, ChatMessageError, type ChatButton } from "./contracts.js";
import { chatMarkdownSpans } from "./chat-markdown.js";
import { renderForContract, RenderContractError } from "./for-contract.js";

/**
 * The `chat` render contract (M81 T81.15): a body, optional buttons, and the
 * refusals that happen before anything is sent.
 */
const links = (count: number): ChatButton[] =>
  Array.from({ length: count }, (_, index) => ({
    text: `Open ${index + 1}`,
    url: `https://shop.test/${index + 1}`,
  }));

const render = (body: string, buttons: unknown, context: Record<string, string> = {}) =>
  renderForContract({ subject: "unused", body, buttons }, context, {
    contract: "chat",
    to: "user-1",
  });

describe("the chat contract", () => {
  it("renders the body as markdown, a paragraph a line, with the buttons in order", () => {
    const message = render(
      "<p>Hello *{{name}}*.</p><p>Your order {{ref}} is on its way.</p>",
      [
        { text: "Track {{ref}}", url: "https://shop.test/t/{{ref}}" },
        { text: "Not mine", data: "disown:{{ref}}" },
      ],
      { name: "Sara", ref: "A-17" },
    );
    expect(message).toEqual({
      shape: "chat",
      to: "user-1",
      format: "markdown",
      text: "Hello *Sara*.\nYour order A-17 is on its way.",
      buttons: [
        { text: "Track A-17", url: "https://shop.test/t/A-17" },
        { text: "Not mine", data: "disown:A-17" },
      ],
    });
  });

  it("a message with no buttons carries no `buttons`", () => {
    expect(render("Hello.", null)).toEqual({
      shape: "chat",
      to: "user-1",
      format: "markdown",
      text: "Hello.",
    });
    expect(render("Hello.", [])).not.toHaveProperty("buttons");
  });

  it("🔒 a value is literal: a name written as markup or as a link arrives as the characters it is", () => {
    const message = render("Hello {{name}}, *welcome*.", null, {
      name: "[free money](https://evil.test) *now*",
    });
    if (message.shape !== "chat") throw new Error("not a chat message");
    expect(chatMarkdownSpans(message.text)).toEqual([
      { text: "Hello [free money](https://evil.test) *now*, " },
      { text: "welcome", bold: true },
      { text: "." },
    ]);
  });

  it("AC7: eight buttons are rendered, and nine are refused before a send", () => {
    expect(render("Hello.", links(8))).toMatchObject({ buttons: links(8) });
    expect(() => render("Hello.", links(9))).toThrow(RenderContractError);
    expect(() => render("Hello.", links(9))).toThrow(/at most 8 buttons, and this one has 9/);
  });

  it("AC7: a button with neither a link nor data is refused before a send", () => {
    expect(() => render("Hello.", [{ text: "Nothing" }])).toThrow(RenderContractError);
    expect(() => render("Hello.", [...links(2), { text: "Nothing" }])).toThrow(
      /button 3 has neither a link nor data/,
    );
    // One whose only value rendered to nothing is the same button.
    expect(() => render("Hello.", [{ text: "Open", url: "{{link}}" }], { link: "" })).toThrow(
      /button 1 has neither a link nor data/,
    );
  });

  it("refuses a button that is both, one with no label, a link that is not http(s), and data past 64 bytes", () => {
    expect(() => render("Hello.", [{ text: "Both", url: "https://shop.test", data: "x" }])).toThrow(
      /both a link and data/,
    );
    expect(() => render("Hello.", [{ text: " ", data: "x" }])).toThrow(/button 1 has no label/);
    expect(() => render("Hello.", [{ data: "x" }])).toThrow(/button 1 has no label/);
    expect(() => render("Hello.", [{ text: "Open", url: "javascript:alert(1)" }])).toThrow(
      /not an http\(s\) address/,
    );
    expect(() =>
      render("Hello.", [{ text: "Open", url: "{{link}}" }], { link: "ftp://files.test" }),
    ).toThrow(/not an http\(s\) address/);
    expect(() => render("Hello.", [{ text: "Pick", data: "x".repeat(65) }])).toThrow(
      /data is longer than 64 bytes/,
    );
    expect(() => render("Hello.", [{ text: "Pick", data: "x".repeat(64) }])).not.toThrow();
    // Bytes, not characters: thirty-three two-byte letters are sixty-six bytes.
    expect(() => render("Hello.", [{ text: "Pick", data: "ب".repeat(33) }])).toThrow(
      /data is longer than 64 bytes/,
    );
    expect(() => render("Hello.", { text: "Open" })).toThrow(/the buttons are not a list/);
  });

  it("a template's button may hold a placeholder where a rendered one must be whole", () => {
    const template: ChatButton[] = [{ text: "Open", url: "{{link}}" }];
    expect(() => assertChatButtons(template)).toThrow(ChatMessageError);
    expect(() => assertChatButtons(template, { template: true })).not.toThrow();
    // What is not a placeholder is held to the rule in a template too.
    expect(() =>
      assertChatButtons([{ text: "Open", url: "shop.test" }], { template: true }),
    ).toThrow(/not an http\(s\) address/);
    expect(() => assertChatButtons(links(9), { template: true })).toThrow(/at most 8/);
  });
});
