const ENTITIES: Readonly<Record<string, string>> = {
  "&nbsp;": " ",
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

/**
 * The entities a template body may carry, read once each and in one pass. One
 * replacement after another reads its own output: `&amp;lt;`, which is the text
 * `&lt;`, came out as `<`.
 */
const decodeEntities = (text: string): string =>
  text.replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]!);

/** A rendered HTML body as text, `separator` standing where a line or a block ended. */
export function htmlToText(html: string, separator: string): string {
  return decodeEntities(
    html
      .replace(/<\s*br\s*\/?\s*>/gi, separator)
      .replace(/<\s*\/\s*(p|div|h[1-4]|li|blockquote|tr)\s*>/gi, separator)
      .replace(/<[^>]+>/g, ""),
  );
}

/** The same with its paragraphs kept, for an email's text part and a chat message. */
export function htmlToParagraphs(html: string): string {
  return htmlToText(html, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
