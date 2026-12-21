import { describe, expect, it } from "vitest";
import { InventoryItemState } from "../../src/generated/prisma/enums.js";
import { TAX_TREATMENT_KINDS } from "../../src/services/commerce/tax/treatment.js";
import {
  serialVerificationResponseSchema,
  serialLookupResponseSchema,
} from "../../src/models/inventory/inventory.schemas.js";
import { taxResolveResponseSchema } from "../../src/models/commerce/tax.schemas.js";

/**
 * A value the server chooses from a closed set is an enum in the document (#94),
 * taken from the constant the code is typed by, so a new value cannot be left
 * out of the contract. A plain string here is what the panel had to copy.
 */
describe("closed values are enums of the constant they come from (#94)", () => {
  it("the state of a serialised item is the Prisma enum, in both places that state it", () => {
    const states = Object.values(InventoryItemState);
    expect(states.length).toBeGreaterThan(0);
    expect(serialVerificationResponseSchema.properties.state.enum).toEqual(states);
    expect(serialLookupResponseSchema.properties.item.properties.state.enum).toEqual(states);
  });

  it("the kind of a tax treatment is the list the type is derived from", () => {
    const treatment = taxResolveResponseSchema.properties.treatment.properties.kind;
    expect(treatment.enum).toEqual([...TAX_TREATMENT_KINDS]);
  });
});
