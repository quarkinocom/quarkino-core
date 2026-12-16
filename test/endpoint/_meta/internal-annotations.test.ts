import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

vi.mock("../../../src/lib/queue/queues.js", () => ({
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { INTERNAL_ANNOTATION_KEYS, expectNoInternalAnnotations } =
  await import("../../helpers/contract.js");

/**
 * An internal remark cannot reach a customer (M37 T37.3b).
 *
 * The requirement is explicit that this is "enforced by a test that scans
 * public payloads, not by reviewer diligence", and the reason is that a
 * hand-maintained list of customer-facing endpoints rots: somebody adds the
 * forty-sixth one and nobody adds it to the list.
 *
 * So the corpus is the OpenAPI document the application itself produces. Every
 * operation outside `/admin` is customer-facing by construction, and its
 * declared response schemas are walked for internal keys at any depth. A new
 * customer-facing endpoint is covered on the day it is added, without being
 * added to anything (AC3).
 *
 * Scanning the SCHEMA rather than live responses is deliberate and is the
 * stronger check here: `fast-json-stringify` serialises against the declared
 * schema, so a key that is not in the schema cannot reach the wire — which
 * means the schema is the actual boundary. A runtime scan would only cover the
 * paths a test happened to exercise.
 */

interface SchemaNode {
  type?: unknown;
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode | SchemaNode[];
  allOf?: SchemaNode[];
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
  [key: string]: unknown;
}

interface SweptSpec {
  paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>;
}

/** Every path in a schema at which an internal key is declared. */
export function leaksIn(schema: unknown, path = "", found: string[] = []): string[] {
  if (!schema || typeof schema !== "object") return found;
  const node = schema as SchemaNode;

  if (node.properties) {
    for (const [key, child] of Object.entries(node.properties)) {
      if (INTERNAL_ANNOTATION_KEYS.includes(key)) found.push(`${path}.${key}`);
      leaksIn(child, `${path}.${key}`, found);
    }
  }
  if (node.items) {
    const items = Array.isArray(node.items) ? node.items : [node.items];
    items.forEach((item, i) => leaksIn(item, `${path}[${i}]`, found));
  }
  for (const combinator of ["allOf", "anyOf", "oneOf"] as const) {
    for (const child of node[combinator] ?? []) leaksIn(child, path, found);
  }
  return found;
}

/** Customer-facing = everything the back office is not. */
function isCustomerFacing(path: string): boolean {
  return !path.startsWith("/admin");
}

describe("internal annotations never reach a customer (M37 T37.3b)", () => {
  let app: FastifyInstance;
  let spec: SweptSpec;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    spec = app.swagger() as unknown as SweptSpec;
  });
  afterAll(async () => app.close());

  it("declares no internal key in any customer-facing response schema (AC1, AC3)", () => {
    const offenders: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      if (!isCustomerFacing(path)) continue;
      for (const [method, operation] of Object.entries(item)) {
        for (const [status, response] of Object.entries(operation.responses ?? {})) {
          const content = (response as { content?: Record<string, { schema?: unknown }> }).content;
          for (const media of Object.values(content ?? {})) {
            for (const at of leaksIn(media.schema)) {
              offenders.push(`${method.toUpperCase()} ${path} ${status}${at}`);
            }
          }
        }
      }
    }
    expect(
      offenders,
      "these customer-facing responses declare an internal annotation. A remark is the back " +
        "office's working memory and is never the customer's:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("covers the whole customer-facing surface, so the sweep is not vacuous", () => {
    const customerPaths = Object.keys(spec.paths).filter(isCustomerFacing);
    // If this ever drops to nothing, the classifier broke and the test above
    // would pass by examining zero endpoints — the failure mode a sweep has.
    expect(customerPaths.length).toBeGreaterThan(50);
  });

  it("catches a deliberately leaking schema, and names the path (AC2)", () => {
    // The fixture the requirement asks for. Without it, a scanner that silently
    // matched nothing would look identical to a clean surface.
    const leaking = {
      type: "object",
      properties: {
        id: { type: "string" },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: { sku: { type: "string" }, remarks: { type: "array" } },
          },
        },
      },
    };
    expect(leaksIn(leaking)).toEqual([".lines[0].remarks"]);
  });

  it("catches one buried in a combinator, where a naive walk would miss it", () => {
    const leaking = {
      allOf: [{ type: "object", properties: { internalNote: { type: "string" } } }],
    };
    expect(leaksIn(leaking)).toEqual([".internalNote"]);
  });

  it("leaves admin responses alone — the exclusion is customer-facing only (AC4)", () => {
    // A remark on an admin payload is the feature working, not a leak.
    const adminPaths = Object.keys(spec.paths).filter((p) => !isCustomerFacing(p));
    expect(adminPaths.some((p) => p.startsWith("/admin/remarks"))).toBe(true);
  });

  it("has a runtime scanner that agrees with the static one", () => {
    // The per-endpoint helper, so a bundle can assert a real body as well.
    expect(() =>
      expectNoInternalAnnotations({ order: { id: "o1", lines: [{ remarks: ["hi"] }] } }),
    ).toThrow();
    expectNoInternalAnnotations({ order: { id: "o1", lines: [{ sku: "x" }] } });
  });
});
