import sanitizeHtml from "sanitize-html";

/**
 * What a `richtext` value may hold (#1285, BUG-CONTENT-01).
 *
 * Rich text was stored raw on M1's assumption that only trusted administrators
 * write it (IDEA-1.1). Organisations, roles as data and support sessions ended
 * that: an editor of one tenant writes HTML that the API hands, unchanged, to
 * every frontend of every tenant on the same origin. WordPress reached the same
 * place with multisite, where only a Super Admin keeps `unfiltered_html`; OWASP's
 * XSS cheat sheet asks for an allow-list sanitiser wherever HTML is accepted.
 *
 * So it is cleaned on WRITE, in the field registry, which every validated
 * writer passes through: the admin API, blocks, imports, translation jobs,
 * `RICHTEXT` settings and recipes. A translation's write-back is cleaned again
 * on its way in, so nothing modifies the value after it is sanitised.
 *
 * The allow-list is prose: `sanitize-html`'s defaults, which are headings,
 * lists, tables, quotes, code and inline formatting, plus images and
 * `del`/`ins`. Not iframes: a video is a `VIDEO` field. Not `style`, beyond
 * alignment, which is how an editor centres a paragraph.
 */
const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "del", "ins"],
  allowedAttributes: {
    a: ["href", "name", "target", "rel", "title"],
    img: ["src", "srcset", "alt", "title", "width", "height", "loading"],
    ol: ["start", "reversed", "type"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan", "scope"],
    "*": ["class", "dir", "lang", "style"],
  },
  allowedStyles: { "*": { "text-align": [/^(left|right|center|justify|start|end)$/] } },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  // An image is fetched by whoever reads the page: never a `data:` document.
  allowedSchemesByTag: { img: ["http", "https"] },
  disallowedTagsMode: "discard",
};

/** A `richtext` value with everything outside the allow-list removed. Idempotent. */
export function sanitizeRichText(html: string): string {
  return sanitizeHtml(html, OPTIONS);
}
