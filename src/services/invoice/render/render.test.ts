import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  renderLegalDocumentPdf,
  UncoveredGlyphError,
  type RenderBranding,
  type RenderableDocument,
  type RenderableLine,
} from "./index.js";
import { rendererAvailable } from "./typst.js";
import { composeFirstParty } from "../../../../test/helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * The renderer, against the real vendored binary (T62.5, #316).
 *
 * These tests REQUIRE `vendor/typst` and `pdftotext` and FAIL when either is
 * missing — never skip. A skipped renderer suite is a renderer nobody tested,
 * indistinguishable from a green one in the summary line (lane contract:
 * fail closed). `node scripts/vendor/renderer.mjs` provisions the binary;
 * poppler-utils provides the extractor; CI installs both in before_script.
 *
 * AC 3 is asserted by EXTRACTION, not by eyeballing pixels, and the fixture
 * dates sit on the calendar boundary (1 Farvardin 1405 = 21 March 2026) —
 * a mid-month date passes against a renderer that ignores the calendar.
 *
 * What extraction can and cannot see, measured in this runtime and pinned
 * here: pdftotext reconstructs logical order from the ToUnicode map, so it
 * proves ORDER and CONTENT; it cannot see a dropped glyph (that is the
 * coverage guard's job, `font-coverage.ts`), and it produces two known
 * residues with this exact font+extractor pair, both asserted below where
 * they occur rather than normalised away silently:
 *  - a combining-hamza carrier (`هٔ`) is emitted on its own text line;
 *  - bidi isolate/embedding controls wrap runs (stripped before comparing).
 */

const scratch = mkdtempSync(join(tmpdir(), "render-test-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function extractText(pdf: Buffer): string {
  const file = join(scratch, `${createHash("sha1").update(pdf).digest("hex").slice(0, 8)}.pdf`);
  writeFileSync(file, pdf);
  return execFileSync("pdftotext", [file, "-"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

/** Logical text: extraction minus the bidi control characters poppler adds. */
function logical(extracted: string): string {
  return extracted.replace(/[‎‏‪-‮⁦-⁩]/gu, "");
}

const boundaryDoc: RenderableDocument = {
  kind: "INVOICE",
  documentNumber: "INV-1405-000042",
  issuedAt: new Date("2026-03-21T10:00:00Z"), // 1 Farvardin 1405 in Tehran
  effectiveAt: new Date("2026-03-21T10:00:00Z"),
  dueAt: new Date("2026-03-21T10:00:00Z"),
  sellerLegalName: "فروشگاه نمونهٔ ایرانیان",
  sellerVatNumber: "IR-411-555-777",
  sellerRegistrationNumber: null,
  sellerAddress: "تهران، خیابان ولیعصر، پلاک ۱۲",
  buyerName: "سارا محمدی",
  buyerEmail: "sara@example.com",
  buyerPhone: null,
  buyerVatNumber: null,
  buyerAddress: "اصفهان، میدان نقش جهان",
  buyerPostalCode: "81456",
  buyerCity: "اصفهان",
  buyerCountryCode: "IR",
  currency: "EUR",
  netMinor: 129075,
  taxMinor: 28397,
  grossMinor: 157472,
  discountMinor: 0,
  shippingMinor: 0,
  taxBreakdown: [{ key: "vat", label: "مالیات بر ارزش افزوده", percent: 22, amountMinor: 28397 }],
  reverseCharge: false,
  taxNoteKey: null,
  reasonKey: null,
  reasonNote: null,
  paymentReference: "PAY-9911",
  contentHash: "sha256:e3b0c44298fc1c149afbf4c8996fb924",
};

const boundaryLines: RenderableLine[] = [
  {
    sortOrder: 1,
    title: "صندلی چوبی دست‌ساز",
    reference: "SKU-CH-042",
    quantity: 2,
    unit: "عدد",
    unitPriceMinor: 45000,
    netMinor: 90000,
  },
  {
    sortOrder: 2,
    title: "میز کنارسالنی",
    reference: "SKU-TB-007",
    quantity: 1,
    unit: "عدد",
    unitPriceMinor: 39075,
    netMinor: 39075,
  },
];

const branding: RenderBranding = { siteName: "فروشگاه نمونه", logo: null };
const persianTehran = { locale: "fa", calendar: "persian", timeZone: "Asia/Tehran" };

function render(
  document: RenderableDocument = boundaryDoc,
  lines: readonly RenderableLine[] = boundaryLines,
  options = persianTehran,
  brand = branding,
) {
  return renderLegalDocumentPdf(document, lines, brand, options);
}

describe("the vendored toolchain is present — these tests refuse to be skipped", () => {
  it("vendor/typst exists (run `node scripts/vendor/renderer.mjs` if this fails)", () => {
    expect(
      rendererAvailable(),
      "typst binary missing — the renderer suite cannot vouch for anything",
    ).toBe(true);
  });

  it("pdftotext is installed (poppler-utils)", () => {
    // Throws (and fails here, by name) when the extractor is absent.
    const banner = execFileSync("pdftotext", ["-v"], { encoding: "utf8", stdio: "pipe" });
    expect(String(banner)).toBeDefined();
  });
});

describe("AC 1 — deterministic: a re-render is never a different invoice", () => {
  it("renders the same document to byte-identical PDFs", async () => {
    const first = await render();
    const second = await render();
    const sha = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
    expect(sha(second.pdf)).toBe(sha(first.pdf));
    expect(first.pdf.length).toBeGreaterThan(10_000);
  });
});

describe("AC 3 — Persian text survives the round trip out of the PDF", () => {
  it("extracts shaped, joined, logically-ordered Persian with the Persian-calendar boundary date", async () => {
    const { pdf } = await render();
    const text = logical(extractText(pdf));

    // The date: 1 Farvardin 1405 — the day a Gregorian-pinned renderer would
    // print as March, and a mis-ordered one as reversed digits. The space
    // between the day digit and the month is a measured extraction residue
    // (poppler re-clusters the digit run), so it is optional HERE and only
    // here; the tokens stay adjacent and ordered.
    expect(text).toMatch(/تاریخ صدور\s*۱\s*فروردین ۱۴۰۵/u);
    expect(text).not.toContain("March");

    // Content tokens in LOGICAL order (pdftotext reconstructs from ToUnicode):
    for (const token of [
      "فاکتور", // the localized title
      "INV-1405-000042",
      "تاریخ صدور",
      "سارا محمدی", // the buyer
      "صندلی چوبی", // a line item
      "میز کنارسالنی",
      "مالیات بر ارزش افزوده", // the frozen tax label
      "مبلغ قابل پرداخت", // grand total, localized
      "sara@example.com",
    ]) {
      expect(text, `missing token: ${token}`).toContain(token);
    }

    // Reversal probes: if the engine emitted visual order, the extraction
    // would carry these backwards. Character-reversed forms must be absent.
    for (const word of ["فروردین", "فاکتور", "محمدی"]) {
      const reversed = [...word].reverse().join("");
      expect(text, `visual-order leak: ${word} reversed`).not.toContain(reversed);
    }

    // Persian digits, grouped the locale's way, with the currency symbol.
    expect(text).toContain("۱٬۲۹۰٫۷۵");
    expect(text).toContain("€");
  });

  it("language is not calendar: an English render on a Persian calendar prints Farvardin in English", async () => {
    // The two axes are independent inputs (T62.2's separation), and this is
    // the combination that catches a renderer deriving one from the other.
    const { pdf } = await render(boundaryDoc, boundaryLines, {
      locale: "en",
      calendar: "persian",
      timeZone: "Asia/Tehran",
    });
    const text = logical(extractText(pdf));
    expect(text).toContain("Invoice");
    expect(text).toContain("Farvardin 1, 1405");
    expect(text).not.toContain("March");
  });

  it("a Gregorian render of the same instant says 21 March 2026", async () => {
    const { pdf } = await render(boundaryDoc, boundaryLines, {
      locale: "en",
      calendar: "gregory",
      timeZone: "Asia/Tehran",
    });
    const text = logical(extractText(pdf));
    expect(text).toContain("March 21, 2026");
    expect(text).not.toContain("Farvardin");
  });
});

describe("AC 4 — branding appears; its absence is a neutral header, not a crash", () => {
  it("prints the instance's name, and a logo when given one", async () => {
    // A 1×1 red PNG.
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
      "base64",
    );
    const withLogo = await render(boundaryDoc, boundaryLines, persianTehran, {
      siteName: "برند آزمایشی",
      logo: { bytes: png, mime: "image/png" },
    });
    expect(logical(extractText(withLogo.pdf))).toContain("برند آزمایشی");

    const withoutLogo = await render(boundaryDoc, boundaryLines, persianTehran, {
      siteName: "برند آزمایشی",
      logo: null,
    });
    expect(logical(extractText(withoutLogo.pdf))).toContain("برند آزمایشی");
  });
});

describe("AC 6 — a long invoice paginates; the totals appear exactly once", () => {
  it("renders 60 lines across pages with repeated table headers and one grand total", async () => {
    const many: RenderableLine[] = Array.from({ length: 60 }, (_, i) => ({
      sortOrder: i + 1,
      title: `کالای شمارهٔ ${new Intl.NumberFormat("fa").format(i + 1)}`,
      reference: `SKU-${String(i + 1).padStart(3, "0")}`,
      quantity: 1,
      unit: "عدد",
      unitPriceMinor: 1000 + i,
      netMinor: 1000 + i,
    }));
    const { pdf } = await render(boundaryDoc, many);
    const raw = extractText(pdf);
    const text = logical(raw);

    const pages = raw.split("\f").filter((page) => page.trim() !== "").length;
    expect(pages).toBeGreaterThan(1);

    // The grand-total label: once, after the last line — never per page.
    expect(text.match(/مبلغ قابل پرداخت/g) ?? []).toHaveLength(1);
    // The repeated table header: once per page (typst's table.header).
    expect((text.match(/قیمت واحد/g) ?? []).length).toBe(pages);
    // Every line made it — first, last, and the count of SKU references.
    expect(text).toContain("SKU-001");
    expect(text).toContain("SKU-060");
    expect((text.match(/SKU-\d{3}/g) ?? []).length).toBe(60);
    // The footer counts the same pages we do.
    expect(text).toContain(`از ${new Intl.NumberFormat("fa").format(pages)}`);
  });
});

describe("the escaping boundary holds under a hostile document", () => {
  it("renders Typst markup in buyer fields as literal text", async () => {
    const hostile: RenderableDocument = {
      ...boundaryDoc,
      buyerName: '#import "secrets.typ": * — *bold* [x]',
      buyerAddress: '#read("/etc/passwd")',
    };
    const { pdf } = await render(hostile);
    const text = logical(extractText(pdf));
    // The markup is ON the page, as characters — not executed, not vanished.
    // The leading `#` of an LTR run inside the RTL paragraph is repositioned
    // by extraction (measured residue), so the assertions pin the payload and
    // count the hashes rather than pinning where bidi parks them.
    expect(text).toContain('import "secrets.typ"');
    expect(text).toContain("*bold* [x]");
    expect(text).toContain('read("/etc/passwd")');
    expect((text.match(/#/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
});

describe("the glyph-coverage guard refuses what the fonts cannot draw", () => {
  it("names the first uncovered character instead of rendering it silently dropped", async () => {
    // Typst drops an uncovered glyph with exit 0 and no diagnostic, and
    // extraction reads the ToUnicode map so even AC 3 cannot see it —
    // measured before this module was written. Refusal is the only guard.
    const cjkBuyer: RenderableDocument = { ...boundaryDoc, buyerName: "山田太郎" };
    await expect(render(cjkBuyer)).rejects.toThrow(UncoveredGlyphError);
    await expect(render(cjkBuyer)).rejects.toThrow(/山/u);
  });
});
