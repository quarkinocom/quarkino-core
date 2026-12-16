/**
 * The markup a chat message's text is written in (M81 T81.15).
 *
 * Three things, the ones the messengers this was drawn from share:
 *
 *     *bold*   _italic_   [label](https://example.test/page)
 *
 * and a backslash before any of `\ * _ [ ] ( )` makes that character literal.
 * Nothing nests. A marker with no partner is itself: `2 * 3` is three
 * characters and a pair of spaces.
 *
 * It is no messenger's own markup, on purpose. Telegram takes a `parse_mode`
 * and requires eighteen characters escaped in its second Markdown
 * (https://core.telegram.org/bots/api#formatting-options); Bale takes no
 * `parse_mode`, reads every text as its own Markdown and documents no escaping
 * rule (https://docs.bale.ai). A text written or escaped for one is wrong in
 * the other, so the engine writes this, and a provider turns the spans below
 * into what its messenger reads. CommonMark's backslash escape is the one
 * rule borrowed (https://spec.commonmark.org/0.31.2/#backslash-escapes).
 */

/** One run of a chat text: plain, bold, italic, or a link with its label. */
export interface ChatSpan {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly url?: string;
}

const SPECIAL = /[\\*_[\]()]/g;
const isSpecial = (char: string): boolean => "\\*_[]()".includes(char);

/**
 * A value as the markup's literal text. What the engine does to every value it
 * interpolates into a chat template, so a person's name cannot become markup
 * or a link.
 */
export function escapeChatMarkdown(value: string): string {
  return value.replace(SPECIAL, "\\$&");
}

/** Read the characters up to an unescaped `close`, unescaping as it goes. */
function until(source: string, from: number, close: string): { text: string; end: number } | null {
  let text = "";
  for (let at = from; at < source.length; at++) {
    const char = source[at]!;
    if (char === "\\" && at + 1 < source.length && isSpecial(source[at + 1]!)) {
      text += source[at + 1]!;
      at += 1;
      continue;
    }
    if (char === "\n" && close !== ")") return null;
    if (char === close) return text === "" ? null : { text, end: at };
    text += char;
  }
  return null;
}

/**
 * The spans of a text in the markup above. A provider maps each to its
 * messenger's own form; joined by their `text` they are the plain reading.
 */
export function chatMarkdownSpans(source: string): ChatSpan[] {
  const spans: ChatSpan[] = [];
  let plain = "";
  const flush = () => {
    if (plain !== "") spans.push({ text: plain });
    plain = "";
  };
  for (let at = 0; at < source.length; at++) {
    const char = source[at]!;
    if (char === "\\" && at + 1 < source.length && isSpecial(source[at + 1]!)) {
      plain += source[at + 1]!;
      at += 1;
      continue;
    }
    if (char === "*" || char === "_") {
      const run = until(source, at + 1, char);
      if (run) {
        flush();
        spans.push(
          char === "*" ? { text: run.text, bold: true } : { text: run.text, italic: true },
        );
        at = run.end;
        continue;
      }
    }
    if (char === "[") {
      const label = until(source, at + 1, "]");
      if (label && source[label.end + 1] === "(") {
        const target = until(source, label.end + 2, ")");
        if (target && /^https?:\/\/\S+$/i.test(target.text)) {
          flush();
          spans.push({ text: label.text, url: target.text });
          at = target.end;
          continue;
        }
      }
    }
    plain += char;
  }
  flush();
  return spans;
}

/** A text of the markup as plain text: what a provider with no markup sends. */
export function chatMarkdownToPlain(source: string): string {
  return chatMarkdownSpans(source)
    .map((span) => (span.url ? `${span.text} (${span.url})` : span.text))
    .join("");
}
