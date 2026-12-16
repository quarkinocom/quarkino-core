/**
 * What a file actually IS, read from its bytes (M36 T36.1c).
 *
 * The declared content type is attacker-controlled — it arrives in the
 * multipart part header — so an allow-list compared against it is an allow-list
 * anybody can walk through by renaming a file. Every upload path now sniffs, not
 * only the document one that happened to (M22 T22.4).
 *
 * A type we have no signature for returns `null`, and the caller falls back to
 * the declared type. That is deliberate rather than lax: text formats (SVG,
 * CSV, plain text) genuinely have no magic bytes, and refusing everything
 * unrecognised would refuse them. The allow-list is still the gate; this closes
 * the hole where a recognised type LIES about being another one.
 */

/** A signature: bytes to match, at an offset, optionally with a second marker. */
interface Signature {
  mime: string;
  bytes: readonly number[];
  offset?: number;
  /** A second run of bytes that must also match, for containers that share a header. */
  also?: { bytes: readonly number[]; offset: number };
}

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/**
 * Ordered: the first match wins, so the more specific signature of two that
 * share a prefix comes first. `RIFF….WEBP` before nothing, `ftyp` before the
 * generic container.
 */
const SIGNATURES: readonly Signature[] = [
  { mime: "application/pdf", bytes: ascii("%PDF") },
  { mime: "image/png", bytes: [0x89, 0x50, 0x4e, 0x47] },
  { mime: "image/jpeg", bytes: [0xff, 0xd8, 0xff] },
  { mime: "image/gif", bytes: ascii("GIF8") },
  {
    mime: "image/webp",
    bytes: ascii("RIFF"),
    also: { bytes: ascii("WEBP"), offset: 8 },
  },
  // ISO base media: `ftyp` at offset 4, then the brand. `qt  ` is MOV, the
  // rest are MP4 family — all served as video/mp4 today.
  { mime: "video/mp4", bytes: ascii("ftyp"), offset: 4 },
  // Matroska/WebM share the EBML header; the brand is deeper than a cheap
  // sniff should read, so both report as WebM and the allow-list decides.
  { mime: "video/webm", bytes: [0x1a, 0x45, 0xdf, 0xa3] },
  // OLE2 compound file — legacy .doc/.xls/.ppt.
  { mime: "application/x-ole-storage", bytes: [0xd0, 0xcf, 0x11, 0xe0] },
  // PK\x03\x04 — every OOXML document and every zip. Which of them it is lives
  // in the archive, so the zip family is reported as one and the DECLARED type
  // decides between its members (see `zipFamily` below).
  { mime: "application/zip", bytes: [0x50, 0x4b, 0x03, 0x04] },
];

function matchesAt(buffer: Buffer, bytes: readonly number[], offset: number): boolean {
  if (buffer.length < offset + bytes.length) return false;
  return bytes.every((byte, i) => buffer[offset + i] === byte);
}

/**
 * The MIME the bytes say they are, or `null` when nothing recognises them.
 *
 * Never throws and never reads beyond the first few bytes: it runs on every
 * upload, before anything has decided the file is acceptable.
 */
export function sniffMime(buffer: Buffer): string | null {
  for (const signature of SIGNATURES) {
    const offset = signature.offset ?? 0;
    if (!matchesAt(buffer, signature.bytes, offset)) continue;
    if (signature.also && !matchesAt(buffer, signature.also.bytes, signature.also.offset)) continue;
    return signature.mime;
  }
  return null;
}

/**
 * The zip-container family: every OOXML document, and the bare archive.
 *
 * They are byte-identical at the header, so a sniff cannot tell a `.docx` from
 * a `.xlsx` from a `.zip` without opening the archive. Treating that as a
 * mismatch would refuse every Office document, so a declared member of this
 * family satisfies a `application/zip` sniff — and the allow-list, which names
 * the specific type, remains the thing that decides.
 */
const ZIP_FAMILY = new Set([
  "application/zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/epub+zip",
  "application/java-archive",
  "application/vnd.oasis.opendocument.text",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.oasis.opendocument.presentation",
]);

/** The OLE2 family — the legacy Office formats, likewise identical at the header. */
const OLE_FAMILY = new Set([
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/x-ole-storage",
]);

/**
 * Which signatures a DECLARED type is expected to match.
 *
 * The reverse of {@link sniffMime}, and both directions are needed. Sniffing
 * alone catches a file that IS recognisably something else — a PNG renamed
 * `.pdf`. It does not catch a file that is recognisably NOTHING: bytes reading
 * `not a pdf` sniff as null, and a check that only compared sniffed-to-declared
 * would wave them through as a PDF.
 *
 * The M22 check this replaces went the other way — it looked up the DECLARED
 * type's signature and required the bytes to match — which caught exactly that
 * case and missed the first one. Doing both is what makes the unified check at
 * least as strict as every check it replaced.
 */
const EXPECTED_BY_DECLARED: ReadonlyMap<string, readonly Signature[]> = (() => {
  const map = new Map<string, Signature[]>();
  const add = (mime: string, signature: Signature) => {
    const list = map.get(mime) ?? [];
    list.push(signature);
    map.set(mime, list);
  };
  for (const signature of SIGNATURES) add(signature.mime, signature);
  // Family members share their container's signature: a `.docx` IS a zip on
  // disk, so requiring it to match the zip header is correct and requiring it
  // to match a docx-specific one would refuse every Office document.
  const zip = SIGNATURES.find((s) => s.mime === "application/zip")!;
  const ole = SIGNATURES.find((s) => s.mime === "application/x-ole-storage")!;
  for (const mime of ZIP_FAMILY) add(mime, zip);
  for (const mime of OLE_FAMILY) add(mime, ole);
  return map;
})();

/**
 * Do the bytes agree with the declared type?
 *
 * Refused when either direction disagrees:
 *
 * 1. The bytes are recognisably something else — a PNG calling itself a PDF.
 * 2. The declared type is one we have a signature for and the bytes do not
 *    match it — anything at all calling itself a PDF.
 *
 * A declared type we have no signature for, carrying bytes we do not recognise,
 * passes: text formats genuinely have no magic bytes, and the allow-list is
 * still the gate.
 */
export function bytesAgreeWithDeclared(buffer: Buffer, declaredMime: string): boolean {
  const declared = declaredMime.toLowerCase();

  const expected = EXPECTED_BY_DECLARED.get(declared);
  if (expected) {
    return expected.some(
      (signature) =>
        matchesAt(buffer, signature.bytes, signature.offset ?? 0) &&
        (!signature.also || matchesAt(buffer, signature.also.bytes, signature.also.offset)),
    );
  }

  const sniffed = sniffMime(buffer);
  if (!sniffed) return true;
  if (sniffed === declared) return true;
  if (sniffed === "application/zip" && ZIP_FAMILY.has(declared)) return true;
  if (sniffed === "application/x-ole-storage" && OLE_FAMILY.has(declared)) return true;
  return false;
}
