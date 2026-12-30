import { Parser } from "htmlparser2";
import {
  BadRequestError,
  MediaTooLargeError,
  UnsupportedMediaError,
} from "../../utils/app-error.js";
import { isSafeSvgValue, safeStylesheet } from "./svg-css.js";
import {
  ANIMATED_ATTRIBUTES,
  ANIMATED_TRANSFORMS,
  SVG_ATTRIBUTES,
  SVG_ELEMENTS,
  TEXT_ATTRIBUTES,
} from "./svg-allowlist.js";

/**
 * SVG sanitization for uploads. An SVG is XML that can carry scripts, event
 * handlers, animations that set a link, outside references and entity
 * declarations, so one served from our own origin, or put inline into a page,
 * is an XSS vector.
 *
 * The document is parsed as XML and written out AGAIN from what the parser
 * read: only the elements and attributes `svg-allowlist.ts` names, every value
 * escaped here. Nothing of the input's own spelling reaches the output, which is
 * why a tag split around another, a handler after a slash or a scheme written
 * in character references has nothing to survive in. Removing patterns from
 * the text, as this file once did, cannot promise that. It is DOMPurify's
 * method (parse, allowlist, serialise) and its SVG profile is where the lists
 * start: https://github.com/cure53/DOMPurify/blob/main/src/tags.ts and `attrs.ts`.
 *
 * What differs from it, and why:
 *  - `<use>` is kept, only with a reference inside the document: icon files
 *    are built on it.
 *  - `<animate>` and `<set>` are kept only where `attributeName` is a plain
 *    drawing attribute; one that names a link, a style or a handler is dropped.
 *  - A tag left open, a value without quotes, an attribute given twice or a
 *    second root is refused rather than repaired: a browser does not draw such
 *    a file as an image either.
 *
 * `/media` also serves an SVG under a `sandbox` policy. A file read straight
 * from object storage or a CDN has no such header, so this may not lean on it.
 */

export const MAX_SVG_BYTES = 512 * 1024; // 512 KB — icons are tiny
/** Deeper than any drawing tool nests; a renderer recurses, so depth is bounded. */
const MAX_DEPTH = 256;
const SVG_MIMES = new Set(["image/svg+xml", "image/svg"]);

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

/** A name the writer may repeat; anything else is not a tag a well-formed file has. */
const XML_NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
/** A reference inside the document, and nothing else. */
const FRAGMENT = /^#[^\s"'<>\\]+$/;
/** Characters XML 1.0 has no way to carry; a character reference can still name them. */
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;

export function isSvgMime(contentType: string): boolean {
  return SVG_MIMES.has(contentType.split(";")[0]?.trim().toLowerCase() ?? "");
}

const escapeText = (value: string): string =>
  value.replace(NOT_XML, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttribute = (value: string): string =>
  escapeText(value)
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#9;")
    .replace(/\n/g, "&#10;")
    .replace(/\r/g, "&#13;");

const notAnSvg = () => new UnsupportedMediaError({ messageKey: "media.file_is_not_a_valid_svg" });

/** Prefix → namespace, as declared at one element and inherited below it. */
type Namespaces = ReadonlyMap<string, string>;

interface Open {
  readonly namespaces: Namespaces;
  /** The element's SVG name where it is written out; null where it and all in it are dropped. */
  readonly name: string | null;
  /** `<style>` collects its text and is written when it closes. */
  css: string | null;
  hasContent: boolean;
  /** Where the opening tag ends; a self-closed element closes at the same place. */
  readonly openedAt: number;
}

function split(name: string): [prefix: string, local: string] {
  const at = name.indexOf(":");
  return at < 0 ? ["", name] : [name.slice(0, at), name.slice(at + 1)];
}

function declared(attributes: ReadonlyMap<string, string>, inherited: Namespaces): Namespaces {
  let own: Map<string, string> | null = null;
  for (const [name, value] of attributes) {
    if (name !== "xmlns" && !name.startsWith("xmlns:")) continue;
    own ??= new Map(inherited);
    own.set(name === "xmlns" ? "" : name.slice(6), value.trim());
  }
  return own ?? inherited;
}

/** The attribute as it is written out, or null where it is dropped. */
function keptAttribute(
  raw: string,
  value: string,
  namespaces: Namespaces,
): [name: string, value: string] | null {
  const [prefix, local] = split(raw);
  const clean = value.replace(NOT_XML, "");
  if (prefix !== "") {
    const namespace = prefix === "xml" ? XML_NS : namespaces.get(prefix);
    if (namespace === XML_NS && (local === "space" || local === "lang")) {
      return [`xml:${local}`, clean];
    }
    if ((namespace ?? (prefix === "xlink" ? XLINK_NS : null)) !== XLINK_NS || local !== "href") {
      return null;
    }
    return FRAGMENT.test(clean.trim()) ? ["xlink:href", clean.trim()] : null;
  }
  if (local === "href") return FRAGMENT.test(clean.trim()) ? ["href", clean.trim()] : null;
  if (TEXT_ATTRIBUTES.has(local) || /^aria-[a-z]+$/.test(local)) return [local, clean];
  return SVG_ATTRIBUTES.has(local) && isSafeSvgValue(clean) ? [local, clean] : null;
}

/** Whether an animation only moves or paints: never one that sets a link, a style or a handler. */
function animatesSafely(name: string, attributes: ReadonlyMap<string, string>): boolean {
  if (name === "animate" || name === "set") {
    return ANIMATED_ATTRIBUTES.has(attributes.get("attributeName") ?? "");
  }
  if (name === "animateTransform") {
    return ANIMATED_TRANSFORMS.has(attributes.get("attributeName") ?? "transform");
  }
  return true;
}

/** Reads the parser's events and writes the allowed part of the document again. */
class SvgWriter {
  private out = "";
  private attributes = new Map<string, string>();
  private readonly stack: Open[] = [];
  private roots = 0;
  private parser: Parser | null = null;
  /** Set by the first thing a well-formed SVG does not have; the parser is not stopped mid-event. */
  malformed = false;

  onparserinit(parser: Parser): void {
    this.parser = parser;
  }

  onattribute(name: string, value: string, quote?: string | null): void {
    // XML quotes every value and names an attribute once.
    if (!quote || !XML_NAME.test(name) || this.attributes.has(name)) this.malformed = true;
    this.attributes.set(name, value);
  }

  onopentag(raw: string): void {
    const attributes = this.attributes;
    this.attributes = new Map();
    const parent = this.stack.at(-1);
    if (!XML_NAME.test(raw) || this.stack.length >= MAX_DEPTH) this.malformed = true;
    const namespaces = declared(attributes, parent?.namespaces ?? new Map());
    const [prefix, local] = split(raw);
    const namespace = namespaces.get(prefix);
    // A file with no `xmlns` at all was always taken for the SVG it says it is.
    const isSvg = namespace === SVG_NS || (prefix === "" && namespace === undefined);

    if (!parent) {
      this.roots += 1;
      if (!isSvg || local !== "svg" || this.roots > 1) this.malformed = true;
    }
    const kept =
      isSvg &&
      (!parent || (parent.name !== null && !["style", "title", "desc"].includes(parent.name))) &&
      SVG_ELEMENTS.has(local) &&
      animatesSafely(local, attributes);
    const openedAt = this.parser?.endIndex ?? -1;
    if (!kept) {
      this.stack.push({ namespaces, name: null, css: null, hasContent: false, openedAt });
      return;
    }
    this.content();
    this.out += `<${local}`;
    if (!parent) this.out += ` xmlns="${SVG_NS}" xmlns:xlink="${XLINK_NS}"`;
    const written = new Set<string>();
    for (const [name, value] of attributes) {
      const attribute = keptAttribute(name, value, namespaces);
      if (!attribute || written.has(attribute[0])) continue;
      written.add(attribute[0]);
      this.out += ` ${attribute[0]}="${escapeAttribute(attribute[1])}"`;
    }
    this.stack.push({
      namespaces,
      name: local,
      css: local === "style" ? "" : null,
      hasContent: false,
      openedAt,
    });
  }

  ontext(text: string): void {
    const open = this.stack.at(-1);
    if (!open) {
      if (text.replace(/^\ufeff/, "").trim() !== "") this.malformed = true;
      return;
    }
    if (open.name === null) return;
    if (open.css !== null) {
      open.css += text;
      return;
    }
    this.content();
    this.out += escapeText(text);
  }

  onclosetag(_name: string, isImplied: boolean): void {
    const open = this.stack.pop();
    // Closed by the parser, not by the file: a tag left open. It says the same
    // of `<path/>`, which closes where it opened.
    if (!open || (isImplied && open.openedAt !== this.parser?.endIndex)) this.malformed = true;
    if (!open || open.name === null) return;
    if (open.css) {
      const css = safeStylesheet(open.css);
      if (css) {
        this.out += `>${escapeText(css)}`;
        open.hasContent = true;
      }
    }
    this.out += open.hasContent ? `</${open.name}>` : "/>";
  }

  /** The parent of what is about to be written has content: end its opening tag. */
  private content(): void {
    const parent = this.stack.at(-1);
    if (!parent || parent.hasContent) return;
    parent.hasContent = true;
    this.out += ">";
  }

  result(): string | null {
    return this.malformed || this.roots !== 1 || this.stack.length > 0 ? null : this.out;
  }
}

/**
 * Sanitize an SVG document. Throws a typed 4xx error for an oversize file, a
 * DOCTYPE/ENTITY declaration (XXE / billion-laughs), and anything that is not
 * one well-formed SVG document. What comes back holds only the allowlisted
 * elements and attributes, and no reference but `#fragment` ones: not in a
 * link, a presentation attribute, a `style` or a stylesheet.
 */
export function sanitizeSvg(input: Buffer | string): string {
  const raw = typeof input === "string" ? input : input.toString("utf8");

  if (Buffer.byteLength(raw, "utf8") > MAX_SVG_BYTES) {
    throw new MediaTooLargeError({
      messageKey: "media.svg_too_large",
      params: { kb: MAX_SVG_BYTES / 1024 },
    });
  }
  if (/<!doctype/i.test(raw) || /<!entity/i.test(raw)) {
    throw new BadRequestError({ messageKey: "media.svg_with_a_doctype_or_entity" });
  }

  const writer = new SvgWriter();
  const parser = new Parser(writer, { xmlMode: true, decodeEntities: true });
  parser.end(raw);
  const cleaned = writer.result();
  if (cleaned === null) throw notAnSvg();
  return cleaned;
}
