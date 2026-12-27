import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../src/app.js");
const { resetDatabase } = await import("../helpers/db.js");
const { catalogFixture } = await import("../fixtures/catalog.js");
const { baseCurrency } = await import("../../src/services/currency/reference-data.js");
const { syncReference } = await import("../helpers/reference.js");
const { bustCurrencyCache } = await import("../../src/services/currency/currency.service.js");
const { catalogIds, publishedProduct } = await import("../endpoint/public/_catalog-fixtures.js");

/**
 * What the busiest reads send to the database (#334): by table, off the
 * wire, so it holds whichever layer sends it. Counted and never timed: a
 * statement costs the process about 0.05 to 0.15 ms to build, send and read
 * back, and that, not the database, is where a page's time goes.
 */
const original = pg.Client.prototype.query;
let sent: string[] = [];

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
  pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
    const [config] = args as [{ text?: string } | string];
    sent.push(typeof config === "string" ? config : (config.text ?? ""));
    return (original as (...all: unknown[]) => unknown).apply(this, args);
  } as typeof original;
});
afterAll(async () => {
  pg.Client.prototype.query = original;
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
});

/** The statements a warm request sent, each as the first table it reads. */
async function statementsOf(url: string, cookie?: string): Promise<string[]> {
  const ask = () => app.inject({ method: "GET", url, ...(cookie ? { headers: { cookie } } : {}) });
  expect((await ask()).statusCode).toBe(200);
  sent = [];
  expect((await ask()).statusCode).toBe(200);
  return sent
    .filter((text) => /^\s*(SELECT|WITH)/i.test(text))
    .map((text) => /FROM\s+(?:"public"\.)?"?([a-z_]+)"?/i.exec(text)?.[1] ?? text);
}

const times = (tables: string[], table: string) => tables.filter((each) => each === table).length;

describe("GET /catalog/products", () => {
  beforeEach(async () => {
    await catalogFixture();
    await syncReference(baseCurrency);
    await bustCurrencyCache();
  });

  it("🔴 reads the product type's row alone while its cards name no field", async () => {
    const ids = await catalogIds();
    await publishedProduct(ids, { slug: "birch-30" });
    const tables = await statementsOf("/catalog/products");
    expect(times(tables, "content_types")).toBe(1);
    expect(tables).not.toContain("content_type_fields");
    expect(tables).not.toContain("content_field_definitions");
  });

  it("🔴 asks the shop's time zone only for a page that holds a variant", async () => {
    const ids = await catalogIds();
    await publishedProduct(ids, { slug: "birch-30" });
    expect(await statementsOf("/catalog/products")).not.toContain("settings");
  });
});
