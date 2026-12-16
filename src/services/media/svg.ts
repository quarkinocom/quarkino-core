/**
 * SVG sanitization for uploaded menu icons. SVG is XML and can carry active
 * content (scripts, event handlers, external/`javascript:` references, entity
 * declarations), so an uploaded SVG served from our own origin is an XSS/XXE
 * vector. We sanitize by **removing** dangerous constructs (case-preserving, so
 * SVG's case-sensitive attributes like `viewBox` survive) and **rejecting**
 * entity/doctype declarations outright. The /media proxy additionally serves
 * SVGs under a locked-down CSP as defense-in-depth.
 */
import {
  BadRequestError,
  MediaTooLargeError,
  UnsupportedMediaError,
} from "../../utils/app-error.js";

export const MAX_SVG_BYTES = 512 * 1024; // 512 KB — icons are tiny
const SVG_MIMES = new Set(["image/svg+xml", "image/svg"]);

export function isSvgMime(contentType: string): boolean {
  return SVG_MIMES.has(contentType.split(";")[0]?.trim().toLowerCase() ?? "");
}

/**
 * Sanitize an SVG document. Throws a typed 4xx error for an oversize file, a
 * non-SVG payload, or a DOCTYPE/ENTITY declaration (XXE / billion-laughs).
 * Returns the cleaned SVG string, guaranteed free of `<script>`,
 * `<foreignObject>`, `on*` handlers, `javascript:` URIs, and any external
 * `href`/`xlink:href`/`src` reference (only same-document `#fragment` refs kept).
 */
export function sanitizeSvg(input: Buffer | string): string {
  const raw = typeof input === "string" ? input : input.toString("utf8");

  if (Buffer.byteLength(raw, "utf8") > MAX_SVG_BYTES) {
    throw new MediaTooLargeError({
      messageKey: "media.svg_too_large",
      params: { kb: MAX_SVG_BYTES / 1024 },
    });
  }
  if (!raw.toLowerCase().includes("<svg")) {
    throw new UnsupportedMediaError({ messageKey: "media.file_is_not_a_valid_svg" });
  }
  if (/<!doctype/i.test(raw) || /<!entity/i.test(raw)) {
    throw new BadRequestError({ messageKey: "media.svg_with_a_doctype_or_entity" });
  }

  const cleaned = raw
    // active content
    .replace(/<script[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<foreignobject[\s\S]*?<\/foreignobject\s*>/gi, "")
    // inline event handlers: on...="…" | '…' | bare
    .replace(/\son[a-z0-9_-]+\s*=\s*"[^"]*"/gi, "")
    .replace(/\son[a-z0-9_-]+\s*=\s*'[^']*'/gi, "")
    .replace(/\son[a-z0-9_-]+\s*=\s*[^\s>]+/gi, "")
    // href/xlink:href/src: keep only same-document #fragment refs, drop the rest
    .replace(
      /\s(xlink:href|href|src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi,
      (
        match: string,
        _attr: string,
        _v: string,
        dq?: string,
        sq?: string,
        bare?: string,
      ): string => {
        const value = (dq ?? sq ?? bare ?? "").trim();
        return value.startsWith("#") ? match : "";
      },
    )
    // belt-and-suspenders: strip any residual javascript: scheme
    .replace(/javascript:/gi, "");

  return cleaned.trim();
}
