import { describe, expect, it } from "vitest";
import {
  isReverseCharge,
  taxNoteKeyFromSnapshot,
  taxNoteKeysOf,
  type OrderRulesSnapshot,
} from "../../../src/services/order/order-rules-snapshot.js";
import {
  buildRenderModel,
  type RenderableDocument,
} from "../../../src/services/invoice/render/render-model.js";
import { composeFirstParty } from "../../helpers/composition.js";

await composeFirstParty();

/**
 * The statutory notes an invoice carries (#1326): one per treatment a group of
 * its lines was given, each citing the provision of that supply.
 */

const treated = (noteKey: string | null, reverseCharge = false) => ({
  treatment: { noteKey, reverseCharge },
});
const snapshotOf = (tax: unknown, supplies?: unknown[]) =>
  ({ version: 1, tax, ...(supplies ? { supplies } : {}) }) as unknown as OrderRulesSnapshot;

describe("the notes an order's snapshot asks for", () => {
  it("an order taxed as one supply asks for its one note, or none", () => {
    expect(taxNoteKeyFromSnapshot(snapshotOf(treated("tax.note.export")))).toBe("tax.note.export");
    expect(taxNoteKeyFromSnapshot(snapshotOf(treated(null)))).toBeNull();
    expect(taxNoteKeyFromSnapshot(null)).toBeNull();
  });

  it("a mixed order asks for each supply's note, once, in the order of its supplies", () => {
    const mixed = snapshotOf(treated("tax.note.export"), [
      { tax: treated("tax.note.export") },
      { tax: treated("tax.note.reverse_charge", true) },
      { tax: treated("tax.note.reverse_charge", true) },
      { tax: treated(null) },
    ]);
    expect(taxNoteKeyFromSnapshot(mixed)).toBe("tax.note.export tax.note.reverse_charge");
    expect(taxNoteKeysOf(taxNoteKeyFromSnapshot(mixed))).toEqual([
      "tax.note.export",
      "tax.note.reverse_charge",
    ]);
    // Reverse-charged in part is reverse-charged: the invoice says so.
    expect(isReverseCharge(mixed)).toBe(true);
    expect(isReverseCharge(snapshotOf(treated("tax.note.export")))).toBe(false);
  });

  it("reads a stored key written before there could be several", () => {
    expect(taxNoteKeysOf("tax.note.reverse_charge")).toEqual(["tax.note.reverse_charge"]);
    expect(taxNoteKeysOf(null)).toEqual([]);
    expect(taxNoteKeysOf("  ")).toEqual([]);
  });
});

describe("the notes the invoice page prints", () => {
  const document: RenderableDocument = {
    kind: "INVOICE",
    documentNumber: "INV-1",
    issuedAt: new Date("2026-03-21T10:00:00Z"),
    effectiveAt: new Date("2026-03-21T10:00:00Z"),
    dueAt: new Date("2026-03-21T10:00:00Z"),
    sellerLegalName: "Seller S.r.l.",
    sellerVatNumber: "IT12345678901",
    sellerRegistrationNumber: null,
    sellerAddress: null,
    buyerName: "Buyer",
    buyerEmail: null,
    buyerPhone: null,
    buyerVatNumber: null,
    buyerAddress: null,
    buyerPostalCode: null,
    buyerCity: null,
    buyerCountryCode: "US",
    currency: "EUR",
    netMinor: 10000,
    taxMinor: 0,
    grossMinor: 10000,
    discountMinor: 0,
    shippingMinor: 0,
    taxBreakdown: [],
    reverseCharge: false,
    taxNoteKey: null,
    reasonKey: null,
    reasonNote: null,
    paymentReference: null,
    contentHash: "sha256:0",
  };
  const notesOf = (over: Partial<RenderableDocument>) =>
    buildRenderModel(
      { ...document, ...over },
      [],
      { siteName: "Shop", logo: null },
      {
        locale: "en",
        calendar: "gregory",
        timeZone: "UTC",
      },
    ).taxNotes;

  it("a zero-rated export carries its exemption reference: it is not a reverse charge, and is still owed one", () => {
    const notes = notesOf({ taxNoteKey: "tax.note.export_goods" });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/Article 146/);
    // A document issued before the notes were told apart stored the plain key,
    // and prints the words it was issued with.
    expect(notesOf({ taxNoteKey: "tax.note.export" })[0]).not.toMatch(/Article/);
  });

  it("goods to a business in another member state cite Art. 138, and a service Art. 196", () => {
    expect(
      notesOf({ reverseCharge: true, taxNoteKey: "tax.note.reverse_charge_goods" })[0],
    ).toMatch(/Article 138/);
    const service = notesOf({ reverseCharge: true, taxNoteKey: "tax.note.reverse_charge" })[0];
    expect(service).toMatch(/reverse charge/i);
    expect(service).toMatch(/Article 196/);
  });

  it("a service supplied outside the union is outside the scope of its VAT, and says nothing of import duties", () => {
    const [note] = notesOf({ taxNoteKey: "tax.note.outside_scope" });
    expect(note).toMatch(/outside the scope/i);
    expect(note).not.toMatch(/import dut/i);
  });

  it("prints every note a mixed order needs, and none where none is needed", () => {
    expect(notesOf({ taxNoteKey: "tax.note.export tax.note.reverse_charge" })).toHaveLength(2);
    expect(notesOf({ taxNoteKey: null })).toEqual([]);
  });
});
