import { describe, expect, it } from "vitest";
import { AppError } from "../../utils/app-error.js";
import { defineLineKind, storedKind } from "../../modules/commerce/public/line-kinds.js";
import {
  BUILT_IN_LINE_KINDS,
  DEFAULT_PRODUCT_KIND,
  PRODUCT_KIND_FIELD,
  basketRequiresShipping,
  lineKindFor,
  namedLineKind,
  requireLineKind,
  requiresReservation,
  resolveProductKind,
} from "./product-kind.js";

/** The kind a stored name answers to; these tests name only kinds that exist. */
const kindOf = (name: string) => requireLineKind(name);

/**
 * Product kind (M29 T29.15; a slot a module may add to since M76 T76.5). The
 * module answers what a line of each kind does — does it ship, does it hold
 * stock, is it a download — and answers it safely for the thousands of entries
 * that predate the field.
 */

describe("resolveProductKind — an absent or broken field is PHYSICAL", () => {
  it("defaults to PHYSICAL, which is what every pre-T29.15 product was", () => {
    expect(DEFAULT_PRODUCT_KIND).toBe("PHYSICAL");
    expect(resolveProductKind({})).toBe("PHYSICAL");
    expect(resolveProductKind({ title: "A bag" })).toBe("PHYSICAL");
  });

  it("never throws on junk — a catalog read must not fail over one bad field", () => {
    for (const data of [
      null,
      undefined,
      "",
      0,
      [],
      "PHYSICAL",
      { [PRODUCT_KIND_FIELD]: 7 },
      { [PRODUCT_KIND_FIELD]: "   " },
      { [PRODUCT_KIND_FIELD]: "not a name!" },
    ]) {
      expect(resolveProductKind(data)).toBe("PHYSICAL");
    }
  });

  it("reads the three real kinds", () => {
    expect(resolveProductKind({ [PRODUCT_KIND_FIELD]: "PHYSICAL" })).toBe("PHYSICAL");
    expect(resolveProductKind({ [PRODUCT_KIND_FIELD]: "DIGITAL" })).toBe("DIGITAL");
    expect(resolveProductKind({ [PRODUCT_KIND_FIELD]: "SERVICE" })).toBe("SERVICE");
  });

  it("tolerates case and padding, because an importer will produce both", () => {
    expect(resolveProductKind({ [PRODUCT_KIND_FIELD]: "digital" })).toBe("DIGITAL");
    expect(resolveProductKind({ [PRODUCT_KIND_FIELD]: "  Service  " })).toBe("SERVICE");
  });

  it("keeps a name no kind here answers to, rather than selling it as goods (M76 T76.5 AC3)", () => {
    // Most often a module's kind with the module off. Read as PHYSICAL — the
    // rule until T76.5, when the core's three were the only kinds — a booking
    // would be held from stock and charged a courier; kept, the cart drops it
    // and a write that needs the kind refuses it.
    expect(resolveProductKind({ [PRODUCT_KIND_FIELD]: "booking" })).toBe("BOOKING");
    expect(lineKindFor("BOOKING")).toBeUndefined();
  });

  it("reads a stored line as forgivingly as an entry: case and padding", () => {
    expect(lineKindFor(" digital ")).toBe(kindOf("DIGITAL"));
  });
});

describe("the built-in kinds answer as the three literals did", () => {
  it("only a physical product ships", () => {
    expect(kindOf("PHYSICAL").requiresShipping).toBe(true);
    expect(kindOf("DIGITAL").requiresShipping).toBe(false);
    expect(kindOf("SERVICE").requiresShipping).toBe(false);
  });

  it("only a physical product holds stock (AC7)", () => {
    // The default catalogue is one-of-one; a file is sold any number of times and must
    // never be taken off the shelf.
    expect(requiresReservation("PHYSICAL")).toBe(true);
    expect(requiresReservation("DIGITAL")).toBe(false);
    expect(requiresReservation("SERVICE")).toBe(false);
  });

  it("only DIGITAL is delivered as a download, and only it needs an account", () => {
    const downloads = (kind: string) => kindOf(kind).deliversDownloads;
    expect(downloads("DIGITAL")).toBe(true);
    expect(downloads("SERVICE")).toBe(false);
    expect(downloads("PHYSICAL")).toBe(false);
    expect(BUILT_IN_LINE_KINDS.map((kind) => kind.implementation.needsAccount)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("each is taxed under the supply rule of its own name", () => {
    for (const kind of BUILT_IN_LINE_KINDS) {
      expect(kind.implementation.supply).toBe(storedKind(kind.key));
      expect(lineKindFor(storedKind(kind.key))).toBe(kind.implementation);
    }
  });
});

describe("a kind no enabled module answers to", () => {
  it("is refused as the instance's fault, a 503 naming the kind — never a 4xx or a 500", () => {
    const refusal = (() => {
      try {
        requireLineKind("BOOKING");
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(refusal).toBeInstanceOf(AppError);
    expect(refusal).toMatchObject({
      statusCode: 503,
      messageKey: "order.line_kind_unavailable",
      messageParams: { kind: "BOOKING" },
    });
    expect(() => requiresReservation("BOOKING")).toThrow(AppError);
  });
});

describe("a kind a request names", () => {
  it("is read as a stored one is, and returned in the form it is stored in", () => {
    expect(namedLineKind(" digital ")).toEqual({ kind: "DIGITAL", lineKind: kindOf("DIGITAL") });
  });

  it("is the caller's word to correct when nothing answers to it: a 422 naming the field", () => {
    expect(() => namedLineKind("BARTER")).toThrow(AppError);
    expect(() => namedLineKind("BARTER", "lines.0.kind")).toThrow(
      expect.objectContaining({
        statusCode: 422,
        messageKey: "order.line_kind_unknown",
        fields: { "lines.0.kind": "order.line_kind_unknown" },
      }),
    );
  });
});

describe("defineLineKind", () => {
  const booking = {
    key: "booking",
    label: "Booking",
    supply: "SERVICE",
    requiresShipping: false,
    holdsStock: false,
    needsAccount: false,
    deliversDownloads: false,
  } as const;

  it("holds a kind to the port where it is defined", () => {
    expect(defineLineKind(booking).implementation.supply).toBe("SERVICE");
    for (const broken of [
      { ...booking, supply: "BARTER" as never },
      { ...booking, holdsStock: "no" as never },
      { ...booking, fulfil: "later" as never },
    ]) {
      expect(() => defineLineKind(broken)).toThrow(/does not implement commerce\.order\.lineKind/);
    }
    expect(() => defineLineKind({ ...booking, key: "Booking" })).toThrow(/lower case/);
  });

  it("refuses a key longer than a request may name", () => {
    const longest = "b".repeat(64);
    expect(defineLineKind({ ...booking, key: longest }).key).toBe(longest);
    expect(() => defineLineKind({ ...booking, key: "b".repeat(65) })).toThrow(
      /longer than 64 characters/,
    );
  });

  it("stores a kind under its key in upper case", () => {
    expect(storedKind("booking")).toBe("BOOKING");
  });
});

describe("basketRequiresShipping", () => {
  const basket = (...names: string[]) => basketRequiresShipping(names.map(kindOf));

  it("is false for an all-digital basket (AC1)", () => {
    expect(basket("DIGITAL", "DIGITAL")).toBe(false);
    expect(basket("DIGITAL", "SERVICE")).toBe(false);
  });

  it("is true the moment ONE physical line is present (AC2)", () => {
    expect(basket("DIGITAL", "PHYSICAL")).toBe(true);
    expect(basket("PHYSICAL")).toBe(true);
  });

  it("is false for an empty basket — there is nothing to send", () => {
    expect(basketRequiresShipping([])).toBe(false);
  });
});
