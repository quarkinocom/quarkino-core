import { describe, expect, it } from "vitest";
import { toAddressDTO } from "../../src/models/account/address.mappers.js";
import type { Address } from "../../src/generated/prisma/client.js";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * What an address DTO projects, and what it deliberately does not (#747).
 *
 * There used to be three `toAddressDTO` implementations — one exported and two
 * module-private — and they drifted. The duplication is not what made it worth
 * an issue; **the duplication that failed asymmetrically** is. When M54 added
 * `divisionId` to the address shape, typecheck went red in the two whose input
 * type was tied to the row and stayed green on the third, which compiled and
 * silently omitted the new field. A reviewer who fixes two red files
 * reasonably concludes they have found all of them.
 *
 * There is now one mapper, and this is the guard that makes the next added
 * column a decision rather than an omission: every scalar on the model is
 * either projected or excused here by name, and an excuse that no longer names
 * a real column has to go. Neither direction alone is enough — the first
 * catches the silent omission, the second stops the excuse list becoming a
 * place where a column goes to be forgotten.
 */

/** Columns that must NOT reach a caller, each with the reason it must not. */
const DELIBERATELY_ABSENT: Readonly<Record<string, string>> = {
  userId:
    "whose address this is. The caller is already that user (the account routes read their own) " +
    "or an operator who resolved them by id, so it adds nothing and it is the field that turns a " +
    "leaked address into a leaked identity.",
  createdAt: "bookkeeping. No surface shows when an address row was written.",
  updatedAt: "the same, and it changes on writes nobody is shown.",
};

/** The scalar columns `model Address` declares, in schema order. */
function addressScalars(): string[] {
  const schema = readSchemaSources();
  const block = /^model Address \{$([\s\S]*?)^\}$/m.exec(schema)?.[1];
  if (!block) throw new Error("model Address not found — this test is measuring nothing");
  const relationTypes = new Set(["User", "UserPhone?", "Division?"]);
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("//") && !line.startsWith("@@"))
    .map((line) => /^(\w+)\s+(\S+)/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .filter(([, , type]) => !relationTypes.has(type!))
    .map(([, name]) => name!);
}

const row: Address = {
  id: "adr_1",
  userId: "usr_1",
  label: "Home",
  firstName: "A",
  lastName: "B",
  company: null,
  address1: "1 Via Roma",
  address2: null,
  city: "Milan",
  province: null,
  zip: "20100",
  countryCode: "IT",
  phone: null,
  secondPhone: null,
  latitude: null,
  longitude: null,
  userPhoneId: null,
  divisionId: null,
  isDefault: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("the address DTO projection is a decision, column by column (#747)", () => {
  it("reads the model — the scanner, before the verdicts", () => {
    const scalars = addressScalars();
    // A scan that silently matched nothing would make everything below pass
    // over an empty corpus.
    expect(scalars).toContain("id");
    expect(scalars).toContain("divisionId");
    expect(scalars, "relation fields are not columns and must not be demanded").not.toContain(
      "user",
    );
    expect(scalars.length).toBeGreaterThan(10);
  });

  it("projects every column that is not excused", () => {
    const projected = new Set(Object.keys(toAddressDTO(row)));
    const missing = addressScalars().filter(
      (name) => !projected.has(name) && DELIBERATELY_ABSENT[name] === undefined,
    );
    expect(
      missing,
      "a column on `Address` that the DTO neither returns nor excuses — decide which, here",
    ).toEqual([]);
  });

  it("returns nothing that is excused, and nothing that is not a column", () => {
    const scalars = new Set(addressScalars());
    const returned = Object.keys(toAddressDTO(row));
    expect(returned.filter((name) => DELIBERATELY_ABSENT[name] !== undefined)).toEqual([]);
    expect(
      returned.filter((name) => !scalars.has(name)),
      "the DTO returns a key no column backs",
    ).toEqual([]);
  });

  it("has no excuse for a column that is gone", () => {
    const scalars = new Set(addressScalars());
    const ghosts = Object.keys(DELIBERATELY_ABSENT).filter((name) => !scalars.has(name));
    expect(ghosts, "excused and absent from the model — delete the entry").toEqual([]);
  });

  it("gives every exclusion a written reason", () => {
    for (const [name, reason] of Object.entries(DELIBERATELY_ABSENT)) {
      expect(reason.length, `${name} needs a reason somebody can disagree with`).toBeGreaterThan(
        40,
      );
    }
  });
});
