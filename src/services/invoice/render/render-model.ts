import { resolveMessage } from "../../../i18n/message-catalog.js";

/**
 * Everything the invoice page shows, as STRINGS (T62.5, #316).
 *
 * The template downstream is dumb on purpose: every date is already formatted
 * in the render's locale and the INSTANCE's calendar (T62.2), every amount in
 * the locale's own digits, every label resolved through the catalogues. This
 * module is where the projection happens, and it is pure — the document and
 * its lines arrive as plain values (structural types, not Prisma's), which is
 * half of AC 2: a function that never sees a client cannot write with one.
 * `render-writes.test.ts` holds the whole directory to that.
 */

/** The stored document, as the renderer is allowed to see it. */
export interface RenderableDocument {
  kind: "INVOICE" | "CREDIT_NOTE";
  documentNumber: string;
  issuedAt: Date;
  effectiveAt: Date;
  dueAt: Date;
  sellerLegalName: string;
  sellerVatNumber: string | null;
  sellerRegistrationNumber: string | null;
  sellerAddress: string | null;
  buyerName: string | null;
  buyerEmail: string | null;
  buyerPhone: string | null;
  buyerVatNumber: string | null;
  buyerAddress: string | null;
  buyerPostalCode: string | null;
  buyerCity: string | null;
  buyerCountryCode: string | null;
  currency: string;
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
  discountMinor: number;
  shippingMinor: number;
  taxBreakdown: unknown;
  reverseCharge: boolean;
  taxNoteKey: string | null;
  reasonKey: string | null;
  reasonNote: string | null;
  paymentReference: string | null;
  contentHash: string;
  /** The number of the invoice a credit note amends, resolved by the caller. */
  reversesDocumentNumber?: string | null;
}

export interface RenderableLine {
  sortOrder: number;
  title: string;
  reference: string | null;
  quantity: number;
  unit: string;
  unitPriceMinor: number;
  netMinor: number;
}

export interface RenderBranding {
  siteName: string;
  /** Raw image bytes, or null for the neutral header (AC 4). */
  logo: { bytes: Buffer; mime: string } | null;
}

export interface RenderOptions {
  /** The render's language — the requester's resolved locale. */
  locale: string;
  /** The INSTANCE's calendar (T62.2); what every date on the page is cut in. */
  calendar: string;
  /** The instance's reporting timezone; a date on paper is a civil day here. */
  timeZone: string;
}

export interface RenderTotalRow {
  label: string;
  value: string;
  strong?: boolean;
}

/** The finished projection the template lays out. */
export interface RenderModel {
  rtl: boolean;
  lang: string;
  brandName: string;
  logo: { bytes: Buffer; mime: string } | null;
  title: string;
  documentNumber: string;
  dateRows: { label: string; value: string }[];
  amendsLine: string | null;
  reasonLine: string | null;
  seller: { heading: string; lines: string[] };
  buyer: { heading: string; lines: string[] };
  columns: { item: string; quantity: string; unitPrice: string; total: string };
  lines: {
    index: string;
    title: string;
    reference: string | null;
    quantity: string;
    unitPrice: string;
    total: string;
  }[];
  totals: RenderTotalRow[];
  /**
   * The statutory notes, one per treatment a group of the document's lines was
   * given (#1326). Printed for every document that stores one: an exempt
   * export owes its reference as a reverse charge owes its words.
   */
  taxNotes: string[];
  paymentReferenceLine: string | null;
  /** `page_of` split around its placeholders, for the template's counters. */
  pageParts: { before: string; between: string; after: string };
  /** The Typst numbering pattern matching the locale's digits (`۱`, `١` or `1`). */
  digitPattern: string;
  integrityLine: string;
}

/** Locales written right-to-left; the instance ships `fa`, the rest are LTR. */
const RTL_LOCALES = new Set(["fa", "ar", "he", "ur"]);

interface TaxComponent {
  label?: unknown;
  percent?: unknown;
  amountMinor?: unknown;
}

export function buildRenderModel(
  document: RenderableDocument,
  lines: readonly RenderableLine[],
  branding: RenderBranding,
  options: RenderOptions,
): RenderModel {
  const { locale, calendar, timeZone } = options;
  const t = (key: string, params?: Record<string, string | number>) =>
    resolveMessage(key, locale, { params });

  const dates = new Intl.DateTimeFormat(`${locale}-u-ca-${calendar}`, {
    dateStyle: "long",
    timeZone,
  });
  const numbers = new Intl.NumberFormat(locale);
  const percents = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
  });
  const currency = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: document.currency,
  });
  // Minor units → major, scaled by the currency's own fraction digits (CLDR,
  // the same table the issuing side rounds with for ISO currencies).
  const digits = currency.resolvedOptions().maximumFractionDigits ?? 2;
  const money = (minor: number) => currency.format(minor / 10 ** digits);

  const sameCivilDay = (a: Date, b: Date) => dates.format(a) === dates.format(b);

  const dateRows = [{ label: t("invoice.pdf.issued"), value: dates.format(document.issuedAt) }];
  if (!sameCivilDay(document.effectiveAt, document.issuedAt)) {
    dateRows.push({ label: t("invoice.pdf.supplied"), value: dates.format(document.effectiveAt) });
  }
  if (!sameCivilDay(document.dueAt, document.issuedAt)) {
    dateRows.push({ label: t("invoice.pdf.due"), value: dates.format(document.dueAt) });
  }

  const sellerLines = [
    document.sellerLegalName,
    ...(document.sellerVatNumber
      ? [t("invoice.pdf.vat_number", { value: document.sellerVatNumber })]
      : []),
    ...(document.sellerRegistrationNumber
      ? [t("invoice.pdf.registration_number", { value: document.sellerRegistrationNumber })]
      : []),
    ...(document.sellerAddress ? [document.sellerAddress] : []),
  ];

  const buyerLines = [
    ...(document.buyerName ? [document.buyerName] : []),
    ...(document.buyerVatNumber
      ? [t("invoice.pdf.vat_number", { value: document.buyerVatNumber })]
      : []),
    ...(document.buyerAddress ? [document.buyerAddress] : []),
    ...[
      [document.buyerPostalCode, document.buyerCity, document.buyerCountryCode]
        .filter(Boolean)
        .join(" "),
    ].filter((line) => line !== ""),
    ...[document.buyerEmail ?? document.buyerPhone].filter((line) => line !== null),
  ];

  const totals: RenderTotalRow[] = [
    { label: t("invoice.pdf.subtotal"), value: money(document.netMinor) },
  ];
  if (document.discountMinor > 0) {
    totals.push({ label: t("invoice.pdf.discount"), value: money(-document.discountMinor) });
  }
  if (document.shippingMinor > 0) {
    totals.push({ label: t("invoice.pdf.shipping"), value: money(document.shippingMinor) });
  }
  for (const component of taxComponents(document.taxBreakdown)) {
    totals.push({ label: component.label, value: money(component.amountMinor) });
  }
  totals.push({
    label: t(
      document.kind === "CREDIT_NOTE"
        ? "invoice.pdf.grand_total_credit"
        : "invoice.pdf.grand_total",
    ),
    value: money(document.grossMinor),
    strong: true,
  });

  function taxComponents(raw: unknown): { label: string; amountMinor: number }[] {
    if (!Array.isArray(raw)) return [];
    return (raw as TaxComponent[])
      .filter((c) => typeof c.amountMinor === "number")
      .map((c) => {
        const label = typeof c.label === "string" ? c.label : t("invoice.pdf.tax");
        const percent =
          typeof c.percent === "number" ? ` (${percents.format(c.percent / 100)})` : "";
        return { label: `${label}${percent}`, amountMinor: c.amountMinor as number };
      });
  }

  // Page numbers are typeset by Typst's counter, so the locale's digit system
  // has to travel as a NUMBERING PATTERN — the three Typst supports cover the
  // catalogues this instance ships.
  const one = numbers.format(1);
  const digitPattern = one === "۱" || one === "١" ? one : "1";

  const pagePattern = t("invoice.pdf.page_of");
  const [before = "", rest = ""] = pagePattern.split("{page}");
  const [between = "", after = ""] = rest.split("{total}");

  return {
    rtl: RTL_LOCALES.has(locale.split("-")[0] ?? locale),
    lang: locale.split("-")[0] ?? locale,
    brandName: branding.siteName,
    logo: branding.logo,
    title: t(
      document.kind === "CREDIT_NOTE"
        ? "invoice.pdf.title_credit_note"
        : "invoice.pdf.title_invoice",
    ),
    documentNumber: document.documentNumber,
    dateRows,
    amendsLine:
      document.kind === "CREDIT_NOTE" && document.reversesDocumentNumber
        ? t("invoice.pdf.amends", { number: document.reversesDocumentNumber })
        : null,
    reasonLine: document.reasonKey
      ? t("invoice.pdf.reason", {
          reason: [resolveMessage(document.reasonKey, locale), document.reasonNote ?? ""]
            .filter(Boolean)
            .join(" — "),
        })
      : null,
    seller: { heading: t("invoice.pdf.seller"), lines: sellerLines },
    buyer: { heading: t("invoice.pdf.buyer"), lines: buyerLines },
    columns: {
      item: t("invoice.pdf.col_item"),
      quantity: t("invoice.pdf.col_quantity"),
      unitPrice: t("invoice.pdf.col_unit_price"),
      total: t("invoice.pdf.col_total"),
    },
    lines: [...lines]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((line, i) => ({
        index: numbers.format(i + 1),
        title: line.title,
        reference: line.reference,
        quantity: `${numbers.format(line.quantity)} ${line.unit}`.trim(),
        unitPrice: money(line.unitPriceMinor),
        total: money(line.netMinor),
      })),
    totals,
    taxNotes: (document.taxNoteKey ?? "")
      .split(" ")
      .filter((key) => key !== "")
      .map((key) => resolveMessage(key, locale)),
    paymentReferenceLine: document.paymentReference
      ? t("invoice.pdf.payment_reference", { value: document.paymentReference })
      : null,
    pageParts: { before, between, after },
    digitPattern,
    integrityLine: t("invoice.pdf.content_hash", { hash: document.contentHash }),
  };
}
