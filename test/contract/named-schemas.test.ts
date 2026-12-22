import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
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

/** Every `$ref` below a node, as the component name it points at. */
function refsIn(node: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) refsIn(item, found);
  } else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "$ref" && typeof value === "string") {
        const match = /^#\/components\/schemas\/(.+)$/.exec(value);
        if (match) found.add(match[1]!);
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
