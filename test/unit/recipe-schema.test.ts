import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  ContentFieldType,
  ContentTypeKind,
  DeliveryType,
  FormFieldType,
  FormStatus,
  MenuLayout,
  MenuLinkType,
  SpecKeyType,
  UgcKind,
  UgcStatus,
} from "../../src/generated/prisma/enums.js";

/**
 * `recipe.schema.json` compiles, and agrees with everything that describes
 * the same thing (M71 T71.7).
 *
 * The file is the envelope with the first-party kinds, generated (M76 D76.9,
 * `gen:extension-points`); each kind's fields are held to its type where the
 * kind is defined (`defineStepKind`), and the enums to the database's here.
 * Two descriptions of one shape drift apart unless something holds them
 * together, so this does.
 */

const SCHEMA_FILE = join(import.meta.dirname, "../../src/recipes/recipe.schema.json");
type Node = Record<string, unknown>;
const schema = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")) as Node & {
  $defs: Record<string, Node>;
};
const defs = schema.$defs;

/** A kind's data fields: its `properties`, and those of every `then` branch it dispatches to. */
function fieldsOf(node: Node): string[] {
  const own = Object.keys((node.properties as Node | undefined) ?? {});
  const branches = ((node.allOf as Node[] | undefined) ?? []).flatMap((branch) =>
    Object.keys(((branch.then as Node | undefined)?.properties as Node | undefined) ?? {}),
  );
  return [...new Set([...own, ...branches])].sort();
}

/** The `enum` of a property, wherever the kind declares it. */
function enumOf(node: Node, property: string): unknown[][] {
  const places = [node, ...((node.allOf as Node[] | undefined) ?? []).map((b) => b.then as Node)];
  return places
    .map(
      (place) =>
        (place?.properties as Record<string, Node> | undefined)?.[property]?.enum as unknown[],
    )
    .filter((values): values is unknown[] => Array.isArray(values));
}

describe("the recipe schema (M71 T71.7)", () => {
  it("is valid JSON Schema 2020-12, and compiles strictly (AC1)", () => {
    const ajv = new Ajv2020({
      strict: true,
      strictTypes: false,
      strictRequired: false,
      allowUnionTypes: true,
      validateFormats: false,
    });
    expect(ajv.validateSchema(schema), JSON.stringify(ajv.errors)).toBe(true);
    expect(() => ajv.compile(schema)).not.toThrow();
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
  });

  it("dispatches every kind to its own data schema, and names the same kinds a required step may have", () => {
    const step = defs.step!;
    const branches = step.allOf as Node[];
    const dispatched = branches
      .slice(0, -1)
      .map((branch) => ((branch.if as Node).properties as Record<string, Node>).kind!.const);
    const defined = Object.keys(defs)
      .filter((name) => name.startsWith("kind-"))
      .map((name) => name.slice("kind-".length));
    expect(dispatched).toEqual(defined);
    // A step not marked optional names one of them (D76.9).
    const required = ((branches.at(-1)!.else as Node).properties as Record<string, Node>).kind!;
    expect(required.enum).toEqual(defined);
    // Reach: the first-party kinds, not an empty list agreeing with itself.
    expect(defined).toContain("product");
    expect(defined.length).toBeGreaterThan(15);
    // Each data schema's own fields, as its kind lists them.
    for (const kind of defined)
      expect(fieldsOf(defs[`kind-${kind}`]!).length, kind).toBeGreaterThan(0);
  });

  it("offers exactly the database's values for every enumerated field", () => {
    const pairs: Array<[string, unknown[], object]> = [
      ["content field types", enumOf(defs["kind-fieldDefinition"]!, "type")[0]!, ContentFieldType],
      ["form field types", enumOf(defs["kind-formField"]!, "type")[0]!, FormFieldType],
      ["content type kinds", enumOf(defs["kind-contentType"]!, "kind")[0]!, ContentTypeKind],
      ["form statuses", enumOf(defs["kind-form"]!, "status")[0]!, FormStatus],
      ["menu layouts", enumOf(defs["kind-menu"]!, "layout")[0]!, MenuLayout],
      ["menu link types", enumOf(defs["content.menuItem"]!, "linkType")[0]!, MenuLinkType],
      ["delivery types", enumOf(defs["kind-shippingMethod"]!, "deliveryType")[0]!, DeliveryType],
      ["UGC kinds", enumOf(defs["kind-ugcPost"]!, "kind")[0]!, UgcKind],
    ];
    for (const [name, inSchema, inDatabase] of pairs) {
      expect([...inSchema].sort(), name).toEqual(Object.values(inDatabase).sort());
    }
  });

  it("offers a deliberate subset where the database has values a recipe must not reach (T71.9)", () => {
    // A spec GROUP is a repeatable field-set whose items have their own
    // shape; a recipe writes the six simple types, and every one of them.
    const keys = ((defs["kind-specForm"]!.properties as Record<string, Node>).groups!.items as Node)
      .properties as Record<string, Node>;
    const keyType = (
      ((keys.keys!.items as Node).properties as Record<string, Node>).type!.enum as string[]
    ).slice();
    expect(keyType.sort()).toEqual(
      Object.values(SpecKeyType)
        .filter((type) => type !== "GROUP")
        .sort(),
    );
    // Demonstration content is published or waiting: a recipe does not ship
    // rejected posts or spam.
    const status = enumOf(defs["kind-ugcPost"]!, "status")[0]!;
    expect([...status].sort()).toEqual(["APPROVED", "PENDING"]);
    for (const value of status) expect(Object.values(UgcStatus)).toContain(value);
  });

  it("🔒 has no field a password, code or a URL to fetch could travel in", () => {
    const text = JSON.stringify(schema);
    // Property names only: the descriptions say what is forbidden, in words.
    const names = [...text.matchAll(/"([A-Za-z_$][\w$]*)":/g)].map((match) =>
      match[1]!.toLowerCase(),
    );
    for (const forbidden of [
      "password",
      "passwordhash",
      "sql",
      "code",
      "script",
      "url",
      "fetch",
      "command",
    ]) {
      expect(names, forbidden).not.toContain(forbidden);
    }
  });
});
