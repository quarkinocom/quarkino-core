import sanitizeHtml from "sanitize-html";

/**
 * Allowlist sanitizer for admin-authored HTML template bodies (defense against
 * stored-XSS in a recipient's email client). Applied when a template is SAVED
 * (M11), so what reaches the render path is already clean; interpolation then
 * escapes the values on top. Deliberately narrow: prose + links + basic
 * structure, no scripts/styles/iframes/event handlers, and only safe URL
 * schemes.
 */
const ALLOWED_TAGS = [
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "a",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "blockquote",
  "span",
  "div",
  "hr",
  "small",
  "pre",
];

const PLACEHOLDER = /\{\{\s*[a-zA-Z0-9_]+\s*\}\}/g;

/**
 * `{{var}}` placeholders inside a URL attribute (e.g. `href="{{confirmUrl}}"`)
 * would be dropped by the URL-scheme filter, since a placeholder isn't a valid
 * URL at save time. Swap each placeholder for a valid-looking token before
 * sanitizing, then restore it — so links survive but everything else is still
 * filtered normally.
 */
export function sanitizeTemplateBody(html: string): string {
  const restore = new Map<string, string>();
  let i = 0;
  const guarded = html.replace(PLACEHOLDER, (match) => {
    const token = `https://placeholder.invalid/${i++}`;
    restore.set(token, match);
    return token;
  });

  let clean = sanitizeHtml(guarded, {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      "*": ["style"],
    },
    // `tel:` as in the rich-text sanitiser: mail clients hand a number to the dialler (#155).
    allowedSchemes: ["http", "https", "mailto", "tel"],
    // Drop disallowed tags entirely (with their content for script/style).
    disallowedTagsMode: "discard",
    // Keep inline styles conservative — no url()/expression() vectors.
    allowedStyles: {
      "*": {
        color: [/^#[0-9a-fA-F]{3,6}$/, /^[a-zA-Z]+$/],
        "text-align": [/^(left|right|center|justify)$/],
        "font-weight": [/^(normal|bold|\d{3})$/],
      },
    },
  });

  for (const [token, original] of restore) {
    clean = clean.split(token).join(original);
  }
  return clean;
}
