import { describe, expect, it } from "vitest";
import { differences, type OpenApiFile } from "../../scripts/openapi/lib.js";
import { namedSchema, schemaNameOf } from "../../src/models/named-schema.js";
import { withNamedComponents, withNameMarks } from "../../src/plugins/openapi-named.js";

/** How a schema's name reaches the document, without the app (#20, 1465 A5). */

const text = { type: "string" } as const;
const person = namedSchema("Person", { type: "object", properties: { id: text, name: text } });
const team = namedSchema("Team", {
  type: "object",
  properties: { id: text, people: { type: "array", items: person } },
});

/** What the generator does between the two steps: each answer copied, marks and all. */
const documentOf = (answers: Record<string, object>): Record<string, unknown> => ({
  paths: Object.fromEntries(
    Object.entries(answers).map(([path, answer]) => [
      path,
      { get: structuredClone(withNameMarks({ response: { 200: answer } })) },
    ]),
  ),
});

describe("a named schema", () => {
  it("is the same object, unchanged, and a spread or an equal of it has no name", () => {
    const plain = { type: "object", properties: { id: text, name: text } };
    expect(namedSchema("Plain", plain)).toBe(plain);
    expect(Object.keys(plain)).toEqual(["type", "properties"]);
    expect(schemaNameOf(person)).toBe("Person");
    expect(schemaNameOf({ ...person })).toBeUndefined();
  });

  it("refuses a second name for one schema, and a name that is no PascalCase", () => {
    expect(() => namedSchema("Human", person)).toThrow(/"Person" cannot be "Human" as well/);
    expect(() => namedSchema("a-person", {})).toThrow(/PascalCase/);
  });
});

describe("the document", () => {
  it("writes a named shape once, a nested one as a `$ref` inside it, and an equal one where it is", () => {
    const equal = { type: "object", properties: { id: text, name: text } };
    const document = withNamedComponents(documentOf({ "/team": team, "/me": person, "/x": equal }));
    expect(document).toEqual({
      paths: {
        "/team": { get: { response: { 200: { $ref: "#/components/schemas/Team" } } } },
        "/me": { get: { response: { 200: { $ref: "#/components/schemas/Person" } } } },
        "/x": { get: { response: { 200: equal } } },
      },
      components: {
        schemas: {
          Person: equal,
          Team: {
            type: "object",
            properties: {
              id: text,
              people: { type: "array", items: { $ref: "#/components/schemas/Person" } },
            },
          },
        },
      },
    });
  });

  it("names every place an object hangs from, when the generator shares one", () => {
    const shared = withNameMarks({ response: { 200: person } }).response[200];
    const document = withNamedComponents({ paths: { "/a": { x: shared, y: shared } } });
    const ref = { $ref: "#/components/schemas/Person" };
    expect(document.paths).toEqual({ "/a": { x: ref, y: ref } });
  });

  it("leaves a route's schema as it is, and hands back the same one where nothing is named", () => {
    const route = { response: { 200: team } };
    const before = structuredClone(route);
    expect(withNameMarks(route)).not.toBe(route);
    expect(route).toEqual(before);
    const plain = { body: { type: "object" }, response: { 200: { type: "object" } } };
    expect(withNameMarks(plain)).toBe(plain);
  });

  it("🔴 refuses two shapes under one name, and a name a shared schema has", () => {
    const other = namedSchema("Person", { type: "object", properties: { id: text } });
    expect(() => withNamedComponents(documentOf({ "/a": person, "/b": other }))).toThrow(
      /\/b: "Person" names a shape that differs/,
    );
    expect(() =>
      withNamedComponents({
        ...documentOf({ "/a": person }),
        components: { schemas: { Person: {} } },
      }),
    ).toThrow(/"Person" is a shared schema's name already/);
  });
});

describe("differences, what `same-shapes.ts` answers by", () => {
  const file = (schema: object, schemas: object) =>
    ({
      paths: { "/a": { get: { schema } } },
      components: { schemas },
    }) as unknown as OpenApiFile;
  const inline = file(person, {});

  it("sees no difference in a name, and one in a description", () => {
    const ref = { $ref: "#/components/schemas/Person" };
    expect(differences(inline, file(ref, { Person: person }))).toEqual([]);
    expect(
      differences(inline, file(ref, { Person: { ...person, description: "Someone." } })),
    ).toEqual(["GET /a"]);
  });
});
