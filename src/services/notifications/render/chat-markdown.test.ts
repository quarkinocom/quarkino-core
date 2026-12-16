import { describe, expect, it } from "vitest";
import { chatMarkdownSpans, chatMarkdownToPlain, escapeChatMarkdown } from "./chat-markdown.js";

/**
 * The markup of a chat message's text (M81 T81.15): three forms and one
 * escape, which a provider turns into what its messenger reads.
 */
describe("chat markdown", () => {
  it("reads bold, italic and a link, and leaves the rest as it is", () => {
    expect(
      chatMarkdownSpans("Hello *Sara*, _welcome_ to [the shop](https://shop.test/a)."),
    ).toEqual([
      { text: "Hello " },
      { text: "Sara", bold: true },
      { text: ", " },
      { text: "welcome", italic: true },
      { text: " to " },
      { text: "the shop", url: "https://shop.test/a" },
      { text: "." },
    ]);
  });

  it("a marker with no partner is itself", () => {
    expect(chatMarkdownSpans("2 * 3 = 6, snake_case")).toEqual([{ text: "2 * 3 = 6, snake_case" }]);
    expect(chatMarkdownSpans("[not a link] (https://x.test)")).toEqual([
      { text: "[not a link] (https://x.test)" },
    ]);
  });

  it("a link that is not an http(s) address is text", () => {
    expect(chatMarkdownSpans("[run](javascript:alert)")).toEqual([
      { text: "[run](javascript:alert)" },
    ]);
  });

  it("a pair does not reach across a line", () => {
    expect(chatMarkdownSpans("a * b\nc * d")).toEqual([{ text: "a * b\nc * d" }]);
  });

  it("🔒 an escaped value is literal text: it cannot become markup or a link", () => {
    for (const value of [
      "*bold*",
      "_it_",
      "[here](https://evil.test)",
      "back\\slash",
      "a*b_c[d](e)",
    ]) {
      const spans = chatMarkdownSpans(`Dear ${escapeChatMarkdown(value)}, hello`);
      expect(spans, value).toEqual([{ text: `Dear ${value}, hello` }]);
    }
  });

  it("an escaped value inside the copy's own markup stays inside it", () => {
    expect(chatMarkdownSpans(`*${escapeChatMarkdown("5 * 4")}*`)).toEqual([
      { text: "5 * 4", bold: true },
    ]);
  });

  it("the plain reading keeps a link's address", () => {
    expect(chatMarkdownToPlain("*Paid*: see [the receipt](https://shop.test/r/1)")).toBe(
      "Paid: see the receipt (https://shop.test/r/1)",
    );
  });
});
