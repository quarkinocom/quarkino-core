import { describe, it, expect } from "vitest";
import { reachableExternals } from "./serializer-externals.js";

/**
 * The narrowing that keeps `routes × shared schemas` from being the cost of
 * starting the app (#1133 follow-up).
 *
 * The property is not "it is smaller" — it is that the compiler can still
 * resolve every reference the route makes. A narrowing that drops a schema the
 * route needs does not fail here; it fails as a broken response body on one
 * endpoint, which is why the closure cases below matter more than the count.
 */

const EXTERNALS = {
  Money: { $id: "Money", type: "object", properties: { cents: { type: "integer" } } },
  OrderLine: {
    $id: "OrderLine",
    type: "object",
    properties: { price: { $ref: "Money#" }, sku: { type: "string" } },
  },
  Order: {
    $id: "Order",
    type: "object",
    properties: { lines: { type: "array", items: { $ref: "OrderLine#" } } },
  },
  Unused: { $id: "Unused", type: "object", properties: { x: { type: "string" } } },
  MenuItem: {
    $id: "MenuItem",
    type: "object",
    // The four trees (#1096): a node whose children are itself.
    properties: { children: { type: "array", items: { $ref: "MenuItem#" } } },
  },
};

describe("reachableExternals", () => {
  it("gives a route that references nothing an empty set — which is nearly every route", () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } } };
    expect(reachableExternals(schema, EXTERNALS)).toEqual({});
  });

  it("🔴 follows a reference through the schemas it names, not one level", () => {
    // `Order` names `OrderLine`, which names `Money`. Handing the compiler only
    // `Order` leaves it with a `$ref` it cannot resolve — the failure this
    // closure exists to prevent.
    const schema = { type: "object", properties: { order: { $ref: "Order#" } } };
    expect(Object.keys(reachableExternals(schema, EXTERNALS)).sort()).toEqual([
      "Money",
      "Order",
      "OrderLine",
    ]);
  });

  it("carries the shared schema objects through unchanged", () => {
    const schema = { $ref: "Money#" };
    expect(reachableExternals(schema, EXTERNALS).Money).toBe(EXTERNALS.Money);
  });

  it("terminates on a schema that references itself", () => {
    const schema = { $ref: "MenuItem#" };
    expect(Object.keys(reachableExternals(schema, EXTERNALS))).toEqual(["MenuItem"]);
  });

  it("reads a pointer into a shared schema as naming that schema", () => {
    const schema = { $ref: "Money#/properties/cents" };
    expect(Object.keys(reachableExternals(schema, EXTERNALS))).toEqual(["Money"]);
  });

  it("leaves a local pointer alone — it resolves inside the schema it sits in", () => {
    const schema = {
      type: "object",
      properties: { a: { $ref: "#/properties/b" }, b: { type: "string" } },
    };
    expect(reachableExternals(schema, EXTERNALS)).toEqual({});
  });

  it("finds a reference at any depth, including inside an array", () => {
    const schema = {
      type: "object",
      properties: {
        rows: { type: "array", items: { anyOf: [{ type: "null" }, { $ref: "Money#" }] } },
      },
    };
    expect(Object.keys(reachableExternals(schema, EXTERNALS))).toEqual(["Money"]);
  });

  it("does not invent a schema for an id the bucket does not hold", () => {
    // The compiler raises its own error naming the missing reference, and that
    // message is better than anything this could substitute for it.
    const schema = { $ref: "NeverRegistered#" };
    expect(reachableExternals(schema, EXTERNALS)).toEqual({});
  });
});
