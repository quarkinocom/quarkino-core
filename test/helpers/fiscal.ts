import { prisma } from "./db.js";
import { ORDER_RULES_SNAPSHOT_VERSION } from "../../src/services/order/order-rules-snapshot.js";
import {
  LEGAL_ADDRESS_KEY,
  LEGAL_CITY_KEY,
  LEGAL_COUNTRY_CODE_KEY,
  LEGAL_NAME_KEY,
  LEGAL_PHONE_KEY,
  LEGAL_POSTAL_CODE_KEY,
  REGISTRATION_NUMBER_KEY,
  VAT_NUMBER_KEY,
} from "../../src/services/settings/legal-settings.js";
import { findOrderById } from "../../src/repositories/order/order.repository.js";
import type { OrderWithDetail } from "../../src/repositories/order/order.repository.js";

/**
 * Fixtures for the M40 fiscal-document suites.
 *
 * The orders these build are deliberately COMPLETE — a real `rulesSnapshot` at
 * the current version, per-line `netCents`/`taxCents`/`taxClassKey`, a tax
 * breakdown that sums to the total. That is what an order placed since M29
 * T29.14 looks like, and issuing against anything less is what T40.2d's
 * insufficiency report exists to refuse.
 */

export interface FiscalLineSpec {
  title: string;
  reference?: string | null;
  quantity?: number;
  unitPriceMinor: number;
  netMinor: number;
  taxMinor: number;
  taxClassKey?: string | null;
  kind?: string;
}

export interface FiscalOrderSpec {
  number: string;
  email?: string;
  currency?: string;
  paidAt?: Date;
  effectiveAt?: Date | null;
  lines: FiscalLineSpec[];
  shippingMinor?: number;
  discountMinor?: number;
  reverseCharge?: boolean;
  taxNoteKey?: string | null;
  countryCode?: string;
  components?: { key: string; label: string; percent: number; amountMinor: number }[];
  userId?: string | null;
  paymentIntentId?: string | null;
}

/** The seller settings a document snapshots at issue. */
export async function seedSellerIdentity(
  overrides: Partial<Record<string, string>> = {},
): Promise<void> {
  const values: Record<string, string> = {
    [LEGAL_NAME_KEY]: "Atelier Nero S.r.l.",
    [VAT_NUMBER_KEY]: "IT01234567890",
    [LEGAL_ADDRESS_KEY]: "Via della Spiga 12",
    [LEGAL_POSTAL_CODE_KEY]: "20121",
    [LEGAL_CITY_KEY]: "Milano",
    [LEGAL_COUNTRY_CODE_KEY]: "IT",
    [LEGAL_PHONE_KEY]: "+39 02 1234567",
    [REGISTRATION_NUMBER_KEY]: "MI-1994-0042",
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    await prisma.setting.upsert({
      where: { key },
      update: { value },
      create: { key, value, group: "legal", type: "TEXT", label: key },
    });
  }
}

/** An order complete enough to issue a faithful invoice from. */
export async function makeFiscalOrder(spec: FiscalOrderSpec): Promise<OrderWithDetail> {
  const lines = spec.lines.map((line) => ({
    title: line.title,
    reference: line.reference ?? null,
    quantity: line.quantity ?? 1,
    unitPriceCents: line.unitPriceMinor,
    netCents: line.netMinor,
    taxCents: line.taxMinor,
    taxClassKey: line.taxClassKey ?? "standard",
    kind: line.kind ?? "PHYSICAL",
  }));
  const netCents = lines.reduce((sum, line) => sum + (line.netCents ?? 0), 0);
  const vatCents = lines.reduce((sum, line) => sum + (line.taxCents ?? 0), 0);
  const shippingCents = spec.shippingMinor ?? 0;
  const totalCents = netCents + vatCents + shippingCents;

  const created = await prisma.order.create({
    data: {
      orderNumber: spec.number,
      email: spec.email ?? "buyer@example.test",
      userId: spec.userId ?? null,
      currency: spec.currency ?? "EUR",
      subtotalCents: netCents,
      discountCents: spec.discountMinor ?? 0,
      shippingCents,
      totalCents,
      netCents,
      vatCents,
      paidAt: spec.paidAt ?? new Date(Date.UTC(2026, 4, 10)),
      ...(spec.effectiveAt === undefined ? {} : { effectiveAt: spec.effectiveAt }),
      paymentStatus: "PAID",
      paymentIntentId: spec.paymentIntentId ?? `pi_${spec.number}`,
      shipTo: {
        firstName: "Giulia",
        lastName: "Rossi",
        address1: "Corso Buenos Aires 33",
        zip: "20124",
        city: "Milano",
        countryCode: spec.countryCode ?? "IT",
      },
      taxBreakdown: spec.components ?? [
        { key: "vat", label: "VAT", percent: 22, amountMinor: vatCents },
      ],
      rulesSnapshot: {
        version: ORDER_RULES_SNAPSHOT_VERSION,
        at: new Date(Date.UTC(2026, 4, 10)).toISOString(),
        currency: {
          code: spec.currency ?? "EUR",
          minorUnit: 2,
          symbol: "€",
          symbolPosition: "BEFORE",
        },
        money: {
          taxBehavior: "INCLUSIVE",
          rounding: "LINE",
          discountTreatment: "PRO_RATA",
          shippingBasis: "TAXED",
          defaultTaxClassKey: "standard",
        },
        tax: {
          place: { countryCode: spec.countryCode ?? "IT", regionCode: null },
          zone: { key: (spec.countryCode ?? "IT").toLowerCase() },
          supplyKind: "PHYSICAL",
          buyer: { vatNumber: spec.reverseCharge ? "DE811234567" : null },
          treatment: {
            reverseCharge: spec.reverseCharge ?? false,
            kind: spec.reverseCharge ? "REVERSE_CHARGE" : "STANDARD",
            zeroRatedReason: null,
            noteKey: spec.taxNoteKey ?? (spec.reverseCharge ? "tax.note.reverse_charge" : null),
          },
          rates: {
            standard: [{ key: "vat", percent: 22, kind: "VAT" }],
          },
        },
        pricing: {
          priceListId: null,
          customerGroupKey: "retail",
          campaignKeys: [],
          baseCurrencyCode: spec.currency ?? "EUR",
        },
        workflowVersion: 1,
        couponCodes: [],
      },
      lines: { create: lines },
    },
  });

  const order = await findOrderById(created.id);
  if (!order) throw new Error("fixture order vanished");
  return order;
}

/**
 * An invoice whose buyer asked to be erased, with the request postponed to
 * `executableAt`. The issuing service is loaded here rather than with the file,
 * so a suite that mocks what it imports still can.
 */
export async function makePendingErasure(executableAt: Date): Promise<{ documentId: string }> {
  const { issueInvoiceForOrder } = await import("../../src/services/invoice/invoice.service.js");
  await seedSellerIdentity();
  const slug = Math.random().toString(36).slice(2, 8);
  const email = `${slug}@example.test`;
  const user = await prisma.user.create({
    data: { email, firstName: "Giulia", lastName: "Rossi" },
  });
  const order = await makeFiscalOrder({
    number: `ORD-${slug}`,
    userId: user.id,
    email,
    lines: [{ title: "Tote", unitPriceMinor: 122_00, netMinor: 100_00, taxMinor: 22_00 }],
  });
  const at = new Date(Date.UTC(2026, 4, 10));
  const document = await prisma.$transaction((tx) =>
    issueInvoiceForOrder(tx, order, { at, effectiveAt: at }),
  );
  if (!document) throw new Error("fixture invoice was not issued");
  await prisma.pendingErasure.create({
    data: {
      userId: user.id,
      subjectEmail: email,
      legalDocumentId: document.id,
      documentNumber: document.documentNumber,
      requestedAt: at,
      executableAt,
    },
  });
  return { documentId: document.id };
}
