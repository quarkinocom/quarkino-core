import { describe, expect, it } from "vitest";
import * as schemas from "../../../src/models/helpdesk/requester.schemas.js";

/**
 * What a requester's response may never carry (#182 C6, D-011 §8.4), read off
 * the schemas: every object is closed, so a name absent here cannot reach the
 * wire whatever a mapper hands the serializer.
 */
const FORBIDDEN = [
  "visibility",
  "authorUserId",
  "assigneeId",
  "departmentId",
  "priority",
  "email",
  "requesterEmail",
  "requesterPhone",
  "internal",
  "note",
  "lastSeq_raw",
];

/** Every property name of every object, and every object that is not closed. */
function walk(node: unknown, path: string, names: string[], open: string[]) {
  if (!node || typeof node !== "object") return;
  const schema = node as Record<string, unknown>;
  if (schema.type === "object" && schema.properties && schema.additionalProperties !== false) {
    open.push(path);
  }
  for (const [name, child] of Object.entries(
    (schema.properties ?? {}) as Record<string, unknown>,
  )) {
    names.push(name);
    walk(child, `${path}.${name}`, names, open);
  }
  if (schema.items) walk(schema.items, `${path}[]`, names, open);
}

const RESPONSES = Object.entries(schemas).filter(
  ([name]) => /(Schema)$/.test(name) && !/(Body|Query|Params|Headers)Schema$/.test(name),
);

describe("the requester's response schemas (#182 C6)", () => {
  it("are found", () => {
    expect(RESPONSES.map(([name]) => name)).toContain("requesterMessageSchema");
  });

  it("are closed, and name no operator-side or address field", () => {
    const names: string[] = [];
    const open: string[] = [];
    for (const [name, schema] of RESPONSES) walk(schema, name, names, open);
    expect(open).toEqual([]);
    expect(names.filter((name) => FORBIDDEN.includes(name))).toEqual([]);
  });
});
