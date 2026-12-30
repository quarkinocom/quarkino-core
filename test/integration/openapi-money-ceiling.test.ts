import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Money says where it stops, in the document (#86).
 *
 * The ceiling is one number, 2 147 483 647 minor units, and the service refuses
 * above it with 422 `money.amount_too_large`. The document used to name it on 6
 * of 270 properties, so a form built from it could not refuse the amount before
 * sending it. It is added to the finished document only: a `maximum` in a route
 * schema would make Fastify answer a generic 400 first, and the endpoint tests
 * that pin the 422 (checkout, order desk, wallet, prices, shipping rates) are the
 * proof that it does not.
 */
const mockQueues = vi.hoisted(() => ({
  transactionalEmailQueue: { add: vi.fn() },
  reservationReleaseQueue: { add: vi.fn() },
  notificationDeliveryQueue: { add: vi.fn() },
  securityRetentionQueue: { add: vi.fn() },
  scheduleReservationRelease: vi.fn(),
}));
vi.mock("../../src/lib/queue/queues.js", () => mockQueues);

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { MONEY_AMOUNT_MAX } = await import("../../src/lib/money/amount-ceiling.js");
const { MONEY_EXCLUSIONS, withMoneyCeiling } = await import("../../src/plugins/openapi-shared.js");

type Json = Record<string, unknown>;
let app: FastifyInstance;
let document: Json;

beforeAll(async () => {
  await resetDatabase();
  app = await buildApp({ modules: "all" });
  await app.ready();
  document = app.swagger() as unknown as Json;
});
afterAll(async () => app?.close());

/** Every money property of a JSON tree, found by walking ALL of it (paths, components, webhooks). */
function moneyProperties(tree: unknown, out: { name: string; schema: Json }[] = []) {
  if (Array.isArray(tree)) tree.forEach((child) => moneyProperties(child, out));
  else if (tree && typeof tree === "object") {
    const node = tree as Json;
    const properties = node.properties as Record<string, Json> | undefined;
    if (properties && typeof properties === "object") {
      for (const [name, schema] of Object.entries(properties)) {
        if (/(Minor|Cents)$/.test(name) && [schema?.type].flat().includes("integer")) {
          out.push({ name, schema });
        }
      }
    }
    for (const child of Object.values(node)) moneyProperties(child, out);
  }
  return out;
}

describe("the document says where money stops (#86)", () => {
  it("🔴 #86: no money property lacks a maximum unless the table says why", () => {
    const all = moneyProperties(document);
    // The walk found them. A named resource is written once, so the copies its
    // operations had are one (270 before the names, 247 on the day of them).
    expect(all.length).toBeGreaterThan(230);
    expect(all.filter(({ name }) => name.endsWith("Minor")).length).toBeGreaterThan(170);

    const without = all.filter(({ schema }) => typeof schema.maximum !== "number");
    const report = { set: 0, kept: [], excluded: [] };
    withMoneyCeiling(document, MONEY_AMOUNT_MAX, report);
    // Running it again adds nothing (idempotent), and it leaves alone exactly the
    // properties without a maximum, each under an entry of the table.
    expect(report.set).toBe(0);
    expect(report.excluded.reduce((sum, count) => sum + count, 0)).toBe(without.length);
  });

  it("every exclusion still matches something, and says why", () => {
    const report = { set: 0, kept: [], excluded: [] as number[] };
    withMoneyCeiling(document, MONEY_AMOUNT_MAX, report);
    MONEY_EXCLUSIONS.forEach((entry, at) => {
      expect(report.excluded[at], entry.reason).toBeGreaterThan(0);
      expect(entry.reason.length).toBeGreaterThan(40);
    });
  });

  it("the ceiling is the service's, and a maximum already there is kept", () => {
    const all = moneyProperties(document);
    const above = all.filter(
      ({ schema }) => typeof schema.maximum === "number" && schema.maximum > MONEY_AMOUNT_MAX,
    );
    // The coupon preview's simulated cart, which is not a stored amount.
    expect(above.map(({ name, schema }) => [name, schema.maximum])).toEqual([
      ["unitPriceMinor", 10_000_000_000],
    ]);
    expect(all.filter(({ schema }) => schema.maximum === 100_000_000).length).toBeGreaterThan(0);
    expect(all.filter(({ schema }) => schema.maximum === MONEY_AMOUNT_MAX).length).toBeGreaterThan(
      200,
    );
  });

  it("only the document has it: the objects the routes validate with are untouched", () => {
    const copy = withMoneyCeiling(
      { components: { schemas: { A: { properties: { xMinor: { type: "integer" } } } } } },
      5,
    );
    const original = {
      components: { schemas: { A: { properties: { xMinor: { type: "integer" } } } } },
    };
    withMoneyCeiling(original, 5);
    expect(JSON.stringify(original)).not.toContain("maximum");
    expect(JSON.stringify(copy)).toContain('"maximum":5');
  });
});
