/**
 * The pure render primitive: `{{variable}}` substitution over a flat context.
 * No logic, no loops, no I/O — deliberately not a Turing-complete template
 * language. It only ever reads the provided context, so a rendered message can
 * carry only what the producer put in (never a secret or ambient value).
 */

// A placeholder is {{ name }} with optional surrounding whitespace; names are
// simple identifiers (the event's declared variables).
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export type RenderContext = Record<string, string>;

/** HTML-escapes a value so an interpolated string can never introduce markup. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** The distinct placeholder names referenced by a template string. */
export function collectPlaceholders(template: string): string[] {
  const names = new Set<string>();
  for (const match of template.matchAll(PLACEHOLDER)) {
    names.add(match[1]!);
  }
  return [...names];
}

/**
 * Substitutes `{{name}}` from `context`. Values are HTML-escaped when
 * `escape` is true (HTML bodies); left raw for plain-text/subject. A name
 * missing from the context is left as a visible `{{name}}` marker rather than
 * silently blanked.
 */
export function interpolate(
  template: string,
  context: RenderContext,
  options: { escape?: boolean } = {},
): string {
  return template.replace(PLACEHOLDER, (whole, name: string, offset: number) => {
    const value = context[name];
    if (value === undefined) {
      return whole;
    }
    if (!options.escape) return value;
    // F-626: escaped FIRST, then the line breaks of what a person typed become
    // `<br>` — in the HTML part only; the text part (`escape: false`) keeps its
    // newlines. Inside `<pre>` they already show, so a second one would double them.
    const escaped = escapeHtml(value);
    return insidePre(template, offset) ? escaped : escaped.replace(/\r\n|\r|\n/g, "<br>");
  });
}

/** Is the position inside an open `<pre>` of this template? */
function insidePre(template: string, offset: number): boolean {
  const before = template.slice(0, offset).toLowerCase();
  return before.lastIndexOf("<pre") > before.lastIndexOf("</pre>");
}
