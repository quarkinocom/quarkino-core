/**
 * The worked examples a credit note's arithmetic is specified BY (M40 T40.3b).
 *
 * These are the specification, not a convenience. Every expected figure below
 * was worked out by hand from the invoice beside it — never derived by running
 * the allocator and recording what it said, which would only prove the
 * allocator agrees with itself.
 *
 * The amounts are awkward on purpose. Convenient numbers hide rounding drift,
 * and drift is the only interesting failure here: a credit that is a cent out
 * against its parent is a credit note an accountant cannot file.
 */

export interface CorpusLine {
  netMinor: number;
  taxMinor: number;
}

export interface CorpusCase {
  name: string;
  /** Why this case is in the corpus — the failure it would catch. */
  why: string;
  currency?: string;
  lines: CorpusLine[];
  /** Tax components as the invoice charged them; they must sum to the tax total. */
  breakdown: { key: string; label: string; percent: number; amountMinor: number }[];
  /** The credit to take, as a gross amount. */
  creditGrossMinor: number;
  expected: {
    grossMinor: number;
    netMinor: number;
    taxMinor: number;
    /** Per line, in line order. A line crediting nothing is omitted. */
    lines: { index: number; netMinor: number; taxMinor: number; grossMinor: number }[];
    /** The credited tax per component, in the invoice's component order. */
    breakdown: number[];
  };
}

export const CREDIT_CORPUS: CorpusCase[] = [
  {
    name: "half of a single 22% line",
    why: "The base case. €61.00 of a €122.00 line is €50.00 net + €11.00 tax, exactly.",
    lines: [{ netMinor: 100_00, taxMinor: 22_00 }],
    breakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 22_00 }],
    creditGrossMinor: 61_00,
    expected: {
      grossMinor: 61_00,
      netMinor: 50_00,
      taxMinor: 11_00,
      lines: [{ index: 0, netMinor: 50_00, taxMinor: 11_00, grossMinor: 61_00 }],
      breakdown: [11_00],
    },
  },
  {
    name: "an awkward third of one line",
    why:
      "€40.67 of €122.00 at 22%. The tax is 2200 x 4067 / 12200 = 733.27, which rounds to 733 — " +
      "and the net is the remainder, 3334, NOT a second rounding of 4067 / 1.22.",
    lines: [{ netMinor: 100_00, taxMinor: 22_00 }],
    breakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 22_00 }],
    creditGrossMinor: 40_67,
    expected: {
      grossMinor: 40_67,
      netMinor: 33_34,
      taxMinor: 7_33,
      lines: [{ index: 0, netMinor: 33_34, taxMinor: 7_33, grossMinor: 40_67 }],
      breakdown: [7_33],
    },
  },
  {
    name: "a discounted line, credited on the discounted base",
    why:
      "The line was quoted at €200.00 and sold for €90.00 net + €19.80 tax after a discount. " +
      "Crediting all of it returns €109.80 — the discounted base, never the list price. The " +
      "figure is the LINE's stored net, so nothing has to know a discount happened.",
    lines: [{ netMinor: 90_00, taxMinor: 19_80 }],
    breakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 19_80 }],
    creditGrossMinor: 109_80,
    expected: {
      grossMinor: 109_80,
      netMinor: 90_00,
      taxMinor: 19_80,
      lines: [{ index: 0, netMinor: 90_00, taxMinor: 19_80, grossMinor: 109_80 }],
      breakdown: [19_80],
    },
  },
  {
    name: "two lines at different rates, credited in full",
    why:
      "22% on €100.00 and 10% on €33.33. A full credit must equal the parent EXACTLY, so each " +
      "line gets back precisely what it carried and no proportional arithmetic runs at all.",
    lines: [
      { netMinor: 100_00, taxMinor: 22_00 },
      { netMinor: 33_33, taxMinor: 3_33 },
    ],
    breakdown: [
      { key: "vat_standard", label: "VAT 22%", percent: 22, amountMinor: 22_00 },
      { key: "vat_reduced", label: "VAT 10%", percent: 10, amountMinor: 3_33 },
    ],
    creditGrossMinor: 158_66,
    expected: {
      grossMinor: 158_66,
      netMinor: 133_33,
      taxMinor: 25_33,
      lines: [
        { index: 0, netMinor: 100_00, taxMinor: 22_00, grossMinor: 122_00 },
        { index: 1, netMinor: 33_33, taxMinor: 3_33, grossMinor: 36_66 },
      ],
      breakdown: [22_00, 3_33],
    },
  },
  {
    name: "a partial credit across two rates",
    why:
      "€79.33 of a €158.66 invoice — exactly half. Spread by remaining gross, 12200 and 3666 of " +
      "15866; half of each is 6100 and 1833, both exact. Line tax is then 2200 x 6100 / 12200 = " +
      "1100, and 333 x 1833 / 3666 = 166.5 which rounds HALF UP to 167 — so the credited tax is " +
      "1267. The components split that 1267 by their own weights on the parent, 2200 : 333, " +
      "which largest-remainder resolves to 1100 and 167. Note the two agree only because both " +
      "use the same discipline; two rounding rules here would disagree by a cent.",
    lines: [
      { netMinor: 100_00, taxMinor: 22_00 },
      { netMinor: 33_33, taxMinor: 3_33 },
    ],
    breakdown: [
      { key: "vat_standard", label: "VAT 22%", percent: 22, amountMinor: 22_00 },
      { key: "vat_reduced", label: "VAT 10%", percent: 10, amountMinor: 3_33 },
    ],
    creditGrossMinor: 79_33,
    expected: {
      grossMinor: 79_33,
      netMinor: 66_66,
      taxMinor: 12_67,
      lines: [
        { index: 0, netMinor: 50_00, taxMinor: 11_00, grossMinor: 61_00 },
        { index: 1, netMinor: 16_66, taxMinor: 1_67, grossMinor: 18_33 },
      ],
      breakdown: [11_00, 1_67],
    },
  },
  {
    name: "reverse charge — net only, no tax at all",
    why:
      "The buyer accounts for the tax, so the invoice carried none and neither does the credit. " +
      "No special case in the allocator: a zero line tax gives a zero credited tax.",
    lines: [{ netMinor: 500_00, taxMinor: 0 }],
    breakdown: [],
    creditGrossMinor: 250_00,
    expected: {
      grossMinor: 250_00,
      netMinor: 250_00,
      taxMinor: 0,
      lines: [{ index: 0, netMinor: 250_00, taxMinor: 0, grossMinor: 250_00 }],
      breakdown: [],
    },
  },
  {
    name: "an exempt supply — likewise, with its own note",
    why:
      "Zero-rated for a different statutory reason than reverse charge. The arithmetic is " +
      "identical; what differs is the note the document carries, which is not the allocator's job.",
    lines: [{ netMinor: 75_49, taxMinor: 0 }],
    breakdown: [],
    creditGrossMinor: 75_49,
    expected: {
      grossMinor: 75_49,
      netMinor: 75_49,
      taxMinor: 0,
      lines: [{ index: 0, netMinor: 75_49, taxMinor: 0, grossMinor: 75_49 }],
      breakdown: [],
    },
  },
  {
    name: "three lines and a credit of one cent",
    why:
      "The smallest credit that can be asked for. Largest-remainder gives the whole cent to the " +
      "line with the biggest remainder rather than losing it, and the other two credit nothing " +
      "and are therefore absent from the note.",
    lines: [
      { netMinor: 10_00, taxMinor: 2_20 },
      { netMinor: 20_00, taxMinor: 4_40 },
      { netMinor: 30_00, taxMinor: 6_60 },
    ],
    breakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 13_20 }],
    creditGrossMinor: 1,
    expected: {
      grossMinor: 1,
      netMinor: 1,
      taxMinor: 0,
      lines: [{ index: 2, netMinor: 1, taxMinor: 0, grossMinor: 1 }],
      breakdown: [0],
    },
  },
];
