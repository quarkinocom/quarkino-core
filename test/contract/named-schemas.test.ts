import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  repeatedAnswerShapes,
  type OpenApiFile,
  type Repeated,
} from "../../scripts/openapi/lib.js";
import { REPO_ROOT } from "../endpoint/_meta/org-scope-predicates.js";

/**
 * The panel's eleven named objects (#20, 1465 A5): each is a component of the OpenAPI document, and
 * the operations that return it name it with a `$ref` instead of writing it out again.
 *
 * The panel derives its types from the document, so an anonymous inline object becomes a type of
 * its own for every operation that carries it. `gen:inventory:check` keeps the committed file equal
 * to what the app serves, which is why checking the file is enough.
 *
 * Not asserted here: that no response CHANGED its shape. That is `npm run spec:diff`, which reads
 * the same file against the merge base.
 */

type Json = Record<string, unknown>;
interface Document {
  paths: Record<string, Record<string, Json>>;
  components: { schemas: Record<string, Json> };
}

const document = JSON.parse(
  readFileSync(join(REPO_ROOT, "docs/endpoints/openapi.json"), "utf8"),
) as Document;

/** The component, the operations that must name it, and where in a 200 or 201 body. */
const NAMED: readonly {
  component: string;
  panelName: string;
  routes: readonly string[];
}[] = [
  {
    component: "User",
    panelName: "User",
    routes: ["GET /admin/users/{id}", "POST /admin/users/", "PATCH /admin/users/{id}"],
  },
  {
    component: "Order",
    panelName: "Order",
    routes: ["GET /admin/orders/", "GET /admin/orders/drafts/{id}"],
  },
  {
    component: "Entry",
    panelName: "Entry",
    routes: ["GET /admin/entries/{id}", "POST /admin/entries/", "PATCH /admin/entries/{id}"],
  },
  {
    component: "ProductUnit",
    panelName: "Product unit",
    routes: ["GET /admin/inventory/products/{entryId}/units", "PATCH /admin/inventory/units/{id}"],
  },
  {
    component: "Role",
    panelName: "Role",
    routes: [
      "GET /admin/roles",
      "GET /admin/roles/{id}",
      "POST /admin/roles",
      "PATCH /admin/roles/{id}",
    ],
  },
  {
    component: "Organisation",
    panelName: "Organisation",
    routes: [
      "GET /admin/organizations",
      "GET /admin/organizations/{id}",
      "POST /admin/organizations",
      "PATCH /admin/organizations/{id}",
    ],
  },
  {
    component: "Asset",
    panelName: "Media",
    routes: ["GET /admin/media/{id}"],
  },
  {
    component: "Transaction",
    panelName: "Transaction",
    routes: ["GET /admin/payments/transactions"],
  },
  {
    component: "Wallet",
    panelName: "Wallet",
    routes: ["GET /admin/wallets/", "GET /admin/wallets/{id}", "POST /admin/wallets/"],
  },
  {
    component: "Currency",
    panelName: "Currency",
    routes: [
      "GET /admin/currencies/",
      "GET /admin/currencies/{code}",
      "POST /admin/currencies/",
      "PATCH /admin/currencies/{code}",
    ],
  },
  {
    component: "Setting",
    panelName: "Setting",
    routes: ["GET /admin/settings/", "GET /admin/settings/{key}", "PATCH /admin/settings/{key}"],
  },
];

/** Every component a node names, directly or through one it names (an order in an `OrderDraft`). */
function refsIn(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) refsIn(item, found);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        const match = /^#\/components\/schemas\/(.+)$/.exec(value);
        if (match && !found.has(match[1]!)) {
          found.add(match[1]!);
          refsIn(document.components.schemas[match[1]!], found);
        }
      } else refsIn(value, found);
    }
  }
  return found;
}

/** The success responses of an operation, resolved no further than the document states them. */
function successOf(route: string): unknown {
  const [method, path] = route.split(" ") as [string, string];
  const operation = document.paths[path]?.[method.toLowerCase()];
  expect(operation, `${route} is not in the document`).toBeDefined();
  const responses = operation!.responses as Record<string, unknown>;
  return Object.entries(responses)
    .filter(([code]) => code.startsWith("2"))
    .map(([, response]) => response);
}

describe("the panel's named schemas (#20, 1465 A5)", () => {
  it("🔴 each of the eleven is a component of the document", () => {
    const missing = NAMED.filter(
      (entry) => document.components.schemas[entry.component] === undefined,
    );
    expect(
      missing.map((entry) => `${entry.panelName} → ${entry.component}`),
      "the panel asked for these by name and the document has no component for them",
    ).toEqual([]);
  });

  for (const { component, panelName, routes } of NAMED) {
    it(`🔴 ${panelName} is named by ${routes.length} of its main operations`, () => {
      const unnamed = routes.filter((route) => !refsIn(successOf(route)).has(component));
      expect(
        unnamed,
        `these answer with the ${panelName} written out inline instead of $ref ${component}`,
      ).toEqual([]);
    });
  }

  it("a component names an object, with properties, and is not the error envelope", () => {
    for (const { component } of NAMED) {
      const schema = document.components.schemas[component]!;
      expect(schema.type, component).toBe("object");
      expect(Object.keys((schema.properties ?? {}) as Json).length, component).toBeGreaterThan(3);
    }
  });
});

/**
 * Shapes that repeat and stay written out, each with why. Found by where the first copy is.
 */
const INLINE_ON_PURPOSE: readonly { at: string; why: string }[] = [
  {
    at: "GET /content/{typeKey}/{slug}/comments",
    why: "a reply inside a reply, to a bounded depth (`nestedPublicItem`): each level is a shape of its own, and a name would have to count them",
  },
];

/**
 * A shape is a resource, not a detail, when three answers carry it and it is
 * larger than a label with a key, or when its copies alone are 2 kB.
 */
const isResource = ({ at, bytes }: Repeated) =>
  (at.length >= 3 && bytes >= 500) || (at.length - 1) * bytes >= 2000;

describe("a repeated resource has a name (#20, 1465 A5)", () => {
  const repeated = repeatedAnswerShapes(document as unknown as OpenApiFile).filter(isResource);
  const excused = (shape: Repeated) =>
    INLINE_ON_PURPOSE.find((entry) => shape.at[0]!.startsWith(`${entry.at} `));

  it("🔴 no resource is written out again in several answers", () => {
    expect(
      repeated
        .filter((shape) => !excused(shape))
        .map(
          (shape) =>
            `{ ${shape.properties.slice(0, 8).join(", ")}${shape.properties.length > 8 ? ", …" : ""} } ` +
            `is written out ${shape.at.length} times, first in ${shape.at[0]}`,
        ),
      "a generated client gets a separate type for each copy: give the schema its name where it is " +
        'defined, `namedSchema("Name", { … })` (src/models/named-schema.ts), and run `npm run gen:inventory`',
    ).toEqual([]);
  });

  it("every exception still repeats", () => {
    const used = new Set(repeated.map(excused));
    expect(INLINE_ON_PURPOSE.filter((entry) => !used.has(entry))).toEqual([]);
  });

  it("reads a real population, and sees a copy that is planted", () => {
    expect(Object.keys(document.components.schemas).length).toBeGreaterThan(150);
    const shape = {
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`property${i}`, { type: "string" }]),
      ),
    };
    const answer = { responses: { 200: { content: { "application/json": { schema: shape } } } } };
    const planted = {
      paths: { "/a": { get: answer }, "/b": { get: answer }, "/c": { get: answer } },
      components: { schemas: {} },
    } as unknown as OpenApiFile;
    expect(repeatedAnswerShapes(planted).filter(isResource)).toHaveLength(1);
  });
});
