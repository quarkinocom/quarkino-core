import { describe, expect, it } from "vitest";
import { PRESENTATIONAL_KEY_PATTERN } from "../../src/services/content/layout/layout-guards.js";
import { assertNoPresentationalKeys } from "../../src/services/content/layout/layout-guards.js";
import { SCHEMA_DIR, readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * Structure carries no styling, and the guard is a test rather than a review
 * habit (M46 T46.1a AC5 + AC10, D46.4).
 *
 * The failure this prevents is gradual. Nobody proposes a theme system inside
 * the content model; somebody adds a background colour to a row because a
 * campaign needs one, and the field after that has a precedent to cite. So the
 * boundary is asserted against the SCHEMA — the row and column models are read
 * back out of `prisma/schema/` and any presentational field is named —
 * which is a check that keeps holding after everyone who agreed to the rule has
 * moved on.
 */

const SCHEMA_PATH = SCHEMA_DIR;

/** The field names declared by one model in the Prisma schema. */
function fieldsOf(model: string): string[] {
  const source = readSchemaSources(SCHEMA_PATH);
  const match = new RegExp(`^model\\s+${model}\\s*\\{([\\s\\S]*?)^\\}`, "m").exec(source);
  expect(match, `${model} must exist in ${SCHEMA_PATH}`).not.toBeNull();
  return match![1]!
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("@@"))
    .map((line) => {
      // The declared name, plus the column it maps to — a `@map("bg_colour")`
      // on an innocently-named field would otherwise walk straight past this.
      const name = line.split(/\s+/)[0]!;
      const mapped = /@map\("([^"]+)"\)/.exec(line)?.[1];
      return mapped ? `${name} ${mapped}` : name;
    });
}

describe("layout carries structure, never styling", () => {
  for (const model of ["EntryRow", "EntryColumn"]) {
    it(`${model} declares no presentational field`, () => {
      const offending = fieldsOf(model).filter((field) => PRESENTATIONAL_KEY_PATTERN.test(field));
      expect(
        offending,
        `${model} must carry no colour, background, font, margin, padding, spacing, ` +
          `shadow or breakpoint field — layout is widths and ordering, and the storefront ` +
          `owns presentation`,
      ).toEqual([]);
    });
  }

  it("refuses a presentational key on a write, naming it", () => {
    let thrown: { messageKey?: string; messageParams?: Record<string, unknown> } | undefined;
    try {
      assertNoPresentationalKeys({ shape: "6-6", backgroundColor: "red" });
    } catch (error) {
      thrown = error as typeof thrown;
    }
    expect(thrown?.messageKey).toBe("layout.styling_not_allowed");
    // Named, not counted: the caller has to be told WHICH key the model refuses.
    expect(thrown?.messageParams).toEqual({ key: "backgroundColor" });
    expect(() => assertNoPresentationalKeys({ shape: "6-6" })).not.toThrow();
  });

  it("catches the spellings somebody would actually reach for", () => {
    for (const key of [
      "colour",
      "color",
      "bgColor",
      "background",
      "fontSize",
      "marginTop",
      "padding",
      "letterSpacing",
      "boxShadow",
      "breakpoint",
    ]) {
      expect(PRESENTATIONAL_KEY_PATTERN.test(key), `"${key}" must be recognised as styling`).toBe(
        true,
      );
    }
    for (const key of ["shape", "width", "sortOrder", "columns", "blockTypeId"]) {
      expect(PRESENTATIONAL_KEY_PATTERN.test(key), `"${key}" is structure, not styling`).toBe(
        false,
      );
    }
  });
});
