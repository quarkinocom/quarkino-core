import { describe, expect, it } from "vitest";
import {
  allocateCreditByAmount,
  allocateCreditByLines,
  type CreditableLine,
} from "../../src/services/invoice/credit-allocation.js";
import { CREDIT_CORPUS } from "../fixtures/credit-allocation-corpus.js";

/**
 * The credit allocator, against the committed corpus (M40 T40.3b).
 *
 * The corpus is the SPECIFICATION: every expected figure in it was worked out by
 * hand from the invoice beside it, never by running this code and recording what
 * it said. A test whose expectation is derived from the implementation proves
 * only that the implementation agrees with itself.
 */

const EUR = { code: "EUR", minorUnit: 2 };

function linesFrom(specs: { netMinor: number; taxMinor: number }[]): CreditableLine[] {
  return specs.map((line, index) => ({
    id: `line-${index}`,
    sortOrder: index,
    netMinor: line.netMinor,
    taxMinor: line.taxMinor,
    grossMinor: line.netMinor + line.taxMinor,
  }));
}

describe("credit allocation corpus (M40 T40.3b AC6)", () => {
  for (const testCase of CREDIT_CORPUS) {
    it(`${testCase.name} — ${testCase.why.split(".")[0]}`, () => {
      const lines = linesFrom(testCase.lines);
      const result = allocateCreditByAmount(
        { currency: EUR, breakdown: testCase.breakdown },
        lines,
        testCase.creditGrossMinor,
      );

      expect(result.grossMinor).toBe(testCase.expected.grossMinor);
      expect(result.netMinor).toBe(testCase.expected.netMinor);
      expect(result.taxMinor).toBe(testCase.expected.taxMinor);

      expect(result.lines).toEqual(
        testCase.expected.lines.map((line) => ({
          lineId: `line-${line.index}`,
          netMinor: line.netMinor,
          taxMinor: line.taxMinor,
          grossMinor: line.grossMinor,
        })),
      );
      expect(result.breakdown.map((component) => component.amountMinor)).toEqual(
        testCase.expected.breakdown,
      );

      // The invariants every case must satisfy, whatever its figures.
      expect(result.netMinor + result.taxMinor).toBe(result.grossMinor);
      expect(result.lines.reduce((sum, line) => sum + line.grossMinor, 0)).toBe(result.grossMinor);
      expect(result.lines.reduce((sum, line) => sum + line.taxMinor, 0)).toBe(result.taxMinor);
      expect(result.breakdown.reduce((sum, part) => sum + part.amountMinor, 0)).toBe(
        result.taxMinor,
      );
    });
  }
});

describe("credit allocation invariants (M40 T40.3b)", () => {
  const breakdown = [{ key: "vat", label: "VAT", percent: 22, amountMinor: 22_00 }];
  const parent = { currency: EUR, breakdown };

  // --- AC7: several partial credits sum to the invoice exactly ---------------

  it("credits an invoice to the cent across many partial credits", () => {
    const lines = linesFrom([
      { netMinor: 100_00, taxMinor: 22_00 },
      { netMinor: 33_33, taxMinor: 3_33 },
      { netMinor: 7_77, taxMinor: 1_71 },
    ]);
    const invoiceGross = lines.reduce((sum, line) => sum + line.grossMinor, 0);

    // Awkward slices, deliberately: convenient ones hide drift.
    let credited = 0;
    const perLine = new Map<string, number>();
    for (const slice of [37_13, 1, 99_99, 40_07]) {
      const withHistory = lines.map((line) => ({
        ...line,
        alreadyCreditedGrossMinor: perLine.get(line.id) ?? 0,
      }));
      const result = allocateCreditByAmount(parent, withHistory, slice);
      credited += result.grossMinor;
      for (const line of result.lines) {
        perLine.set(line.lineId, (perLine.get(line.lineId) ?? 0) + line.grossMinor);
      }
    }
    // The remainder, taken as a final credit.
    const withHistory = lines.map((line) => ({
      ...line,
      alreadyCreditedGrossMinor: perLine.get(line.id) ?? 0,
    }));
    const last = allocateCreditByAmount(parent, withHistory, invoiceGross);
    credited += last.grossMinor;

    // No drift: the parts sum to the whole, not to the whole minus a cent.
    expect(credited).toBe(invoiceGross);
  });

  it("never credits more than the invoice has left", () => {
    const lines = linesFrom([{ netMinor: 100_00, taxMinor: 22_00 }]);
    const result = allocateCreditByAmount(parent, lines, 999_999_00);
    expect(result.grossMinor).toBe(122_00);
  });

  it("credits nothing once the invoice is fully credited", () => {
    const lines = linesFrom([{ netMinor: 100_00, taxMinor: 22_00 }]).map((line) => ({
      ...line,
      alreadyCreditedGrossMinor: line.grossMinor,
    }));
    const result = allocateCreditByAmount(parent, lines, 50_00);
    expect(result.grossMinor).toBe(0);
    expect(result.lines).toEqual([]);
  });

  it("spreads a credit over what each line has LEFT, not over its original gross", () => {
    // The trap: a line already credited in full would otherwise absorb part of a
    // later credit, which either overshoots it or strands cents on the others.
    const lines = linesFrom([
      { netMinor: 100_00, taxMinor: 22_00 },
      { netMinor: 100_00, taxMinor: 22_00 },
    ]);
    lines[0]!.alreadyCreditedGrossMinor = 122_00;

    const result = allocateCreditByAmount(parent, lines, 61_00);
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]!.lineId).toBe("line-1");
    expect(result.lines[0]!.grossMinor).toBe(61_00);
  });

  // --- AC8: deterministic ----------------------------------------------------

  it("allocates identically whatever order the lines arrive in", () => {
    const lines = linesFrom([
      { netMinor: 33_33, taxMinor: 7_33 },
      { netMinor: 66_67, taxMinor: 14_67 },
      { netMinor: 11_11, taxMinor: 2_44 },
    ]);
    const forwards = allocateCreditByAmount(parent, lines, 71_49);
    const backwards = allocateCreditByAmount(parent, [...lines].reverse(), 71_49);
    // Sorted by the document's own line order inside the allocator, so row
    // order cannot change the answer.
    expect(backwards).toEqual(forwards);
  });

  it("gives the same answer twice for the same inputs", () => {
    const lines = linesFrom([{ netMinor: 100_00, taxMinor: 22_00 }]);
    expect(allocateCreditByAmount(parent, lines, 40_67)).toEqual(
      allocateCreditByAmount(parent, lines, 40_67),
    );
  });

  // --- selecting lines explicitly -------------------------------------------

  it("credits exactly the lines an operator names", () => {
    const lines = linesFrom([
      { netMinor: 100_00, taxMinor: 22_00 },
      { netMinor: 50_00, taxMinor: 11_00 },
    ]);
    const result = allocateCreditByLines(parent, lines, [{ lineId: "line-1" }]);

    expect(result.grossMinor).toBe(61_00);
    expect(result.lines).toEqual([
      { lineId: "line-1", netMinor: 50_00, taxMinor: 11_00, grossMinor: 61_00 },
    ]);
  });

  it("clamps a named line to what it has left", () => {
    const lines = linesFrom([{ netMinor: 100_00, taxMinor: 22_00 }]);
    lines[0]!.alreadyCreditedGrossMinor = 100_00;
    const result = allocateCreditByLines(parent, lines, [{ lineId: "line-0", grossMinor: 122_00 }]);
    expect(result.grossMinor).toBe(22_00);
  });

  it("ignores a line that is not on the invoice", () => {
    const lines = linesFrom([{ netMinor: 100_00, taxMinor: 22_00 }]);
    const result = allocateCreditByLines(parent, lines, [{ lineId: "not-a-line" }]);
    expect(result.grossMinor).toBe(0);
  });

  it("credits named lines in the document's order, not the caller's", () => {
    const lines = linesFrom([
      { netMinor: 10_00, taxMinor: 2_20 },
      { netMinor: 20_00, taxMinor: 4_40 },
    ]);
    const result = allocateCreditByLines(parent, lines, [
      { lineId: "line-1" },
      { lineId: "line-0" },
    ]);
    expect(result.lines.map((line) => line.lineId)).toEqual(["line-0", "line-1"]);
  });

  // --- the component split ---------------------------------------------------

  it("splits credited tax across components so the parts sum to it exactly", () => {
    const lines = linesFrom([
      { netMinor: 100_00, taxMinor: 22_00 },
      { netMinor: 100_00, taxMinor: 10_00 },
    ]);
    const twoRates = {
      currency: EUR,
      breakdown: [
        { key: "a", label: "A", percent: 22, amountMinor: 22_00 },
        { key: "b", label: "B", percent: 10, amountMinor: 10_00 },
      ],
    };
    const result = allocateCreditByAmount(twoRates, lines, 77_77);
    expect(result.breakdown.reduce((sum, part) => sum + part.amountMinor, 0)).toBe(result.taxMinor);
    expect(result.breakdown.map((c) => c.key)).toEqual(["a", "b"]);
  });

  it("returns zeroed components rather than dropping them when no tax is credited", () => {
    const lines = linesFrom([{ netMinor: 100_00, taxMinor: 0 }]);
    const result = allocateCreditByAmount(
      { currency: EUR, breakdown: [{ key: "vat", label: "VAT", percent: 22, amountMinor: 0 }] },
      lines,
      50_00,
    );
    // A component present on the invoice stays present on the note, at zero —
    // dropping it would make the two documents' shapes disagree for a reader
    // comparing them.
    expect(result.breakdown).toEqual([{ key: "vat", label: "VAT", percent: 22, amountMinor: 0 }]);
  });
});

describe("a credit of named lines takes back those lines' own tax, component by component (#1325)", () => {
  // A €122.00 bag at 22%, a €110.00 book at 10% and a €100.00 reverse-charged service.
  const lines: CreditableLine[] = [
    {
      id: "bag",
      sortOrder: 0,
      netMinor: 10000,
      taxMinor: 2200,
      grossMinor: 12200,
      taxPercentBasis: 2200,
    },
    {
      id: "book",
      sortOrder: 1,
      netMinor: 10000,
      taxMinor: 1000,
      grossMinor: 11000,
      taxPercentBasis: 1000,
    },
    {
      id: "service",
      sortOrder: 2,
      netMinor: 10000,
      taxMinor: 0,
      grossMinor: 10000,
      taxPercentBasis: 0,
    },
  ];
  const invoice = {
    currency: EUR,
    breakdown: [
      { key: "vat", label: "VAT", percent: 22, amountMinor: 2200 },
      { key: "vat", label: "VAT", percent: 10, amountMinor: 1000 },
    ],
  };
  const split = (result: { breakdown: { percent: number; amountMinor: number }[] }) =>
    result.breakdown.map((component) => [component.percent, component.amountMinor]);

  it("the untaxed service gives back no tax, where its share of the order's average was €9.64", () => {
    const result = allocateCreditByLines(invoice, lines, [{ lineId: "service" }]);
    expect(result).toMatchObject({ grossMinor: 10000, netMinor: 10000, taxMinor: 0 });
    expect(split(result)).toEqual([
      [22, 0],
      [10, 0],
    ]);
  });

  it("the book gives back its 10%, and none of the bag's 22%", () => {
    const result = allocateCreditByLines(invoice, lines, [{ lineId: "book" }]);
    expect(result.taxMinor).toBe(1000);
    expect(split(result)).toEqual([
      [22, 0],
      [10, 1000],
    ]);
  });

  it("half of the bag and the whole book: each rate gives back what its lines carried", () => {
    const result = allocateCreditByLines(invoice, lines, [
      { lineId: "bag", grossMinor: 6100 },
      { lineId: "book" },
    ]);
    expect(result.taxMinor).toBe(2100);
    expect(split(result)).toEqual([
      [22, 1100],
      [10, 1000],
    ]);
  });

  it("every line credited by name gives back the invoice's breakdown exactly", () => {
    const result = allocateCreditByLines(
      invoice,
      lines,
      lines.map((line) => ({ lineId: line.id })),
    );
    expect(split(result)).toEqual([
      [22, 2200],
      [10, 1000],
    ]);
  });

  it("a line whose rate is not one component (a state and a city tax) is shared as before", () => {
    const compound: CreditableLine[] = [
      {
        id: "a",
        sortOrder: 0,
        netMinor: 10000,
        taxMinor: 900,
        grossMinor: 10900,
        taxPercentBasis: 900,
      },
    ];
    const result = allocateCreditByLines(
      {
        currency: EUR,
        breakdown: [
          { key: "state", label: "State", percent: 6, amountMinor: 600 },
          { key: "city", label: "City", percent: 3, amountMinor: 300 },
        ],
      },
      compound,
      [{ lineId: "a", grossMinor: 5450 }],
    );
    expect(result.taxMinor).toBe(450);
    expect(split(result)).toEqual([
      [6, 300],
      [3, 150],
    ]);
  });

  it("lines with no rate recorded are shared by the invoice's components, as they always were", () => {
    const bare = lines.map(({ taxPercentBasis: _basis, ...line }) => line);
    const result = allocateCreditByLines(invoice, bare, [{ lineId: "book" }]);
    expect(result.taxMinor).toBe(1000);
    // 1000 shared 2200 : 1000.
    expect(split(result)).toEqual([
      [22, 688],
      [10, 312],
    ]);
  });
});
