import { FontCoverage } from "./font-coverage.js";
import { buildRenderModel } from "./render-model.js";
import type {
  RenderBranding,
  RenderOptions,
  RenderableDocument,
  RenderableLine,
} from "./render-model.js";
import { compileTypst, TypstRenderError, VENDORED_FONT_FILES } from "./typst.js";
import { typstSource } from "./typst-template.js";

/**
 * A stored legal document → PDF bytes (T62.5, #316).
 *
 * Pure of the database by construction: the document arrives as values, the
 * PDF leaves as bytes, and nothing in this directory imports Prisma or a
 * repository — `render-writes.test.ts` fails the build if that ever changes
 * (AC 2). Deterministic by construction: the fonts and the compiler are the
 * vendored, sha256-pinned ones, and the PDF's timestamp is the DOCUMENT's
 * issue time (AC 1).
 *
 * Before Typst runs, every string that will reach the page is checked against
 * the vendored fonts' own cmap coverage. Typst drops an uncovered glyph
 * silently (exit 0, no diagnostic — measured), so without this gate a buyer
 * whose name the font cannot draw would receive a legally-relevant page with
 * the name half-missing and no one would know. Refusing loudly is the only
 * honest behaviour a fiscal renderer has.
 */

let coverage: FontCoverage | null = null;

function vendoredCoverage(): FontCoverage {
  coverage ??= new FontCoverage(VENDORED_FONT_FILES);
  return coverage;
}

/** Test seam: force the next render to re-read the vendored font files. */
export function resetFontCoverageCache(): void {
  coverage = null;
}

export class UncoveredGlyphError extends Error {
  constructor(readonly character: string) {
    super(
      `character "${character}" (U+${character.codePointAt(0)!.toString(16).toUpperCase()}) ` +
        "is not covered by the vendored fonts; refusing to render a page with it silently dropped",
    );
    this.name = "UncoveredGlyphError";
  }
}

export interface RenderResult {
  pdf: Buffer;
  /** What the render was a function of — recorded beside the artefact. */
  inputs: { locale: string; calendar: string; timeZone: string };
}

export async function renderLegalDocumentPdf(
  document: RenderableDocument,
  lines: readonly RenderableLine[],
  branding: RenderBranding,
  options: RenderOptions,
): Promise<RenderResult> {
  const model = buildRenderModel(document, lines, branding, options);

  const guard = vendoredCoverage();
  for (const text of renderedStrings(model)) {
    const uncovered = guard.firstUncovered(text);
    if (uncovered) throw new UncoveredGlyphError(uncovered);
  }

  const logoFile = model.logo ? logoFileName(model.logo.mime) : null;
  const source = typstSource(model, logoFile);
  const pdf = await compileTypst({
    source,
    creationTimestamp: Math.floor(document.issuedAt.getTime() / 1000),
    assets: model.logo && logoFile ? { [logoFile]: model.logo.bytes } : {},
  });
  return { pdf, inputs: { ...options } };
}

function logoFileName(mime: string): string | null {
  // Typst reads the format from the extension; anything else renders no logo
  // rather than failing the document over decoration.
  if (mime === "image/png") return "logo.png";
  if (mime === "image/jpeg") return "logo.jpg";
  if (mime === "image/svg+xml") return "logo.svg";
  return null;
}

/** Every string the template will put on the page, for the coverage gate. */
function renderedStrings(model: ReturnType<typeof buildRenderModel>): string[] {
  return [
    model.brandName,
    model.title,
    model.documentNumber,
    ...model.dateRows.flatMap((row) => [row.label, row.value]),
    model.amendsLine ?? "",
    model.reasonLine ?? "",
    model.seller.heading,
    ...model.seller.lines,
    model.buyer.heading,
    ...model.buyer.lines,
    ...Object.values(model.columns),
    ...model.lines.flatMap((line) => [
      line.index,
      line.title,
      line.reference ?? "",
      line.quantity,
      line.unitPrice,
      line.total,
    ]),
    ...model.totals.flatMap((row) => [row.label, row.value]),
    ...model.taxNotes,
    model.paymentReferenceLine ?? "",
    model.pageParts.before,
    model.pageParts.between,
    model.pageParts.after,
    model.integrityLine,
  ];
}

export { TypstRenderError };
export type { RenderBranding, RenderOptions, RenderableDocument, RenderableLine };
