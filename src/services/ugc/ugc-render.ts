import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

/**
 * Body rendering + sanitization for UGC (M24 T24.3). A post's body is stored
 * twice: `bodySource` (exactly as typed) and `bodyHtml` (safe-to-render). The
 * body may be plain text, Markdown, or limited HTML — all three are funneled
 * through a hard sanitizer allow-list, so no `<script>`, `<iframe>`, `on*`
 * handler, `style`, or `javascript:` URL can ever survive into `bodyHtml` (D8).
 */

export type UgcBodyFormat = "plain" | "markdown" | "html";

/** The strict allow-list — deliberately small (comment/review formatting only). */
const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "p",
    "br",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "blockquote",
    "code",
    "pre",
    "ul",
    "ol",
    "li",
    "a",
  ],
  allowedAttributes: {
    a: ["href", "rel", "target"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  // Drop the whole element (and its contents) for anything dangerous, rather
  // than leaving escaped inner text behind.
  disallowedTagsMode: "discard",
  nonTextTags: ["style", "script", "textarea", "option", "noscript", "iframe"],
  // Force safe link semantics on every anchor.
  transformTags: {
    a: sanitizeHtml.simpleTransform("a", { rel: "nofollow noopener noreferrer", target: "_blank" }),
  },
};

function normalizeFormat(format: string | undefined): UgcBodyFormat {
  return format === "markdown" || format === "html" ? format : "plain";
}

/**
 * Render a raw body to sanitized HTML. Returns the normalized format alongside
 * the HTML so the caller persists a consistent `bodyFormat`. Plain text is
 * HTML-escaped and newline-preserved; Markdown is compiled then sanitized; HTML
 * is sanitized directly.
 */
export function renderBody(
  source: string,
  format?: string,
): { bodyHtml: string; bodyFormat: UgcBodyFormat } {
  const fmt = normalizeFormat(format);
  let rawHtml: string;
  if (fmt === "markdown") {
    rawHtml = marked.parse(source, { async: false, gfm: true, breaks: true });
  } else if (fmt === "html") {
    rawHtml = source;
  } else {
    // Plain text: escape by sanitizing with no tags allowed, then keep line breaks.
    const escaped = sanitizeHtml(source, { allowedTags: [], allowedAttributes: {} });
    rawHtml = escaped.replace(/\r?\n/g, "<br />");
  }
  const bodyHtml = sanitizeHtml(rawHtml, SANITIZE_OPTIONS).trim();
  return { bodyHtml, bodyFormat: fmt };
}
