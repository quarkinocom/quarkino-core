import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { previewResponseSchema } from "../../src/models/notifications/notification.schemas.js";

/**
 * `previewResponseSchema` is the union of every `ChannelMessage` shape, and it
 * became a union only because closing its root exposed that it was not one:
 * `push` and `inbox` carry a `data` payload that no property named, which the
 * open root had been carrying undeclared since T41.1c.
 *
 * A property list copied out of five interfaces goes stale the day a sixth
 * contract is added — and the failure is silent in the direction that matters,
 * because a field the schema does not name is dropped rather than refused. So
 * the union is READ from `contracts.ts` rather than restated here, and the
 * comparison runs in both directions: a shape field the schema is missing, and
 * a schema property no shape produces.
 */

const CONTRACTS = "src/services/notifications/render/contracts.ts";

/** Every field name declared by an `export interface …ChannelMessage` block. */
function shapeFields(): Map<string, string[]> {
  const source = readFileSync(CONTRACTS, "utf8");
  const out = new Map<string, string[]>();
  const blocks = source.matchAll(/export interface (\w*ChannelMessage) \{([\s\S]*?)\n\}/g);
  for (const match of blocks) {
    const name = match[1] ?? "";
    const body = match[2] ?? "";
    // `readonly` too: the chat shape declares its fields so (M81 T81.15), and a
    // parser that read past them would report a shape with no fields.
    const fields = [...body.matchAll(/^\s{2}(?:readonly )?(\w+)\??:/gm)].map((m) => m[1] ?? "");
    out.set(name, fields);
  }
  return out;
}

/** What the preview adds on top of the message it renders. */
const PREVIEW_ONLY = ["unresolved"];

describe("the template preview declares every channel shape's fields", () => {
  const byShape = shapeFields();
  const declared = Object.keys(previewResponseSchema.properties);

  it("reads a plausible set of shapes out of contracts.ts", () => {
    // The corpus check: a regex that stops matching would make every
    // assertion below vacuously true.
    expect(byShape.size, "no ChannelMessage interfaces were parsed").toBeGreaterThanOrEqual(5);
    for (const [name, fields] of byShape) {
      expect(fields, `${name} parsed with no fields`).toContain("shape");
      expect(fields, `${name} parsed with no recipient`).toContain("to");
    }
  });

  it("declares every field of every shape", () => {
    const missing: string[] = [];
    for (const [name, fields] of byShape) {
      for (const field of fields) {
        if (!declared.includes(field)) missing.push(`${name}.${field}`);
      }
    }
    expect(missing, "a shape field the preview schema would silently drop").toEqual([]);
  });

  it("declares nothing no shape produces", () => {
    const produced = new Set([...byShape.values()].flat());
    const extra = declared.filter((p) => !produced.has(p) && !PREVIEW_ONLY.includes(p));
    expect(extra, "a preview property no channel shape can fill").toEqual([]);
  });

  it("is closed at the root, so the union above is the whole contract", () => {
    expect(
      (previewResponseSchema as { additionalProperties?: unknown }).additionalProperties,
    ).toBeUndefined();
  });
});
