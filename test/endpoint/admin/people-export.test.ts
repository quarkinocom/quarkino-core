import { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asOperatorIn } from "../../helpers/actors.js";
import { parseCsv } from "../../helpers/csv.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";
import { collectStream } from "../../helpers/storage.js";
import type { MediaStorage } from "../../../src/lib/storage/media-storage.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const objects = new Map<string, Buffer>();
const storage = {
  putStream: async ({ body, key }: { body: Readable; key: string }) => {
    objects.set(key, await collectStream(body));
    return key;
  },
  delete: (key: string) => Promise.resolve(void objects.delete(key)),
} as unknown as MediaStorage;
vi.mock("../../../src/lib/storage/s3-storage.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getMediaStorage: () => storage,
  storageForTarget: () => storage,
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { runTransferJob } = await import("../../../src/lib/queue/workers/transfer-run.worker.js");
const { peopleExport } = await import("../../../src/services/export/definitions/people.export.js");

/**
 * An organisation's own people as a file, and the views kept of their list
 * (#296). The file is made of what `GET /admin/people` is made of, so two
 * organisations that share a customer each take out what they themselves hold.
 */
let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ modules: "all" });
  await app.ready();
});
afterAll(async () => app.close());

type Org = { id: string; key: string };
let shop: Org;
let other: Org;
let n = 0;
const next = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(n += 1)}`;
beforeEach(async () => {
  await resetDatabase();
  objects.clear();
  shop = await prisma.organization.create({ data: { key: next("shop"), name: "Shop" } });
  other = await prisma.organization.create({ data: { key: next("other"), name: "Other" } });
});

const day = (d: number) => new Date(Date.UTC(2026, 2, d));
const person = (firstName: string, lastName = "Bruni") =>
  prisma.user.create({
    data: {
      email: `${next("secret")}@account.test`,
      phone: `+3999${(n += 1)}`,
      firstName,
      lastName,
    },
  });
const order = (org: Org, userId: string, at: Date, email: string) =>
  prisma.order.create({
    data: {
      organizationId: org.id,
      orderNumber: next("O"),
      userId,
      email,
      createdAt: at,
      customerActedAt: at,
      subtotalCents: 0,
      totalCents: 0,
      netCents: 0,
      vatCents: 0,
    },
  });

type Operator = Awaited<ReturnType<typeof asOperatorIn>>;
const SELLER = ["users:manage", "orders:manage", "personal_data:export"] as const;
const KEY = "people.of_organization";
const post = (who: Operator, url: string, payload: object) =>
  app.inject({ method: "POST", url, headers: who.headers, payload });
const get = (who: Operator, url: string) =>
  app.inject({ method: "GET", url, headers: who.headers });

/** Ask for the file, let the worker build it, and read it: a record per row, by header. */
async function file(who: Operator, body: object = {}) {
  const asked = await post(who, "/admin/exports/", {
    definitionKey: KEY,
    format: "csv",
    reason: "taking our customers out",
    ...body,
  });
  expect(asked.statusCode, asked.body).toBe(202);
  const id = asked.json<{ job: { id: string } }>().job.id;
  await runTransferJob({ jobId: id });
  const job = await prisma.transferJob.findUniqueOrThrow({ where: { id } });
  expect(job.status, job.errorKey ?? "").toBe("READY");
  const raw = objects.get(job.objectKey!)!.toString("utf8");
  const [header = [], ...rows] = parseCsv(raw.replace(/^\uFEFF/, ""));
  return {
    raw,
    header,
    rows: rows
      .map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])))
      // Operators are members, and so among the people.
      .filter((row) => !/^kernel\.members [0-9-]+$/.test(row.Relations ?? "")),
  };
}

describe("POST /admin/exports/ — the people of an organisation as a file", () => {
  it("🔴 two organisations that share a customer each take out only what they hold", async () => {
    const sara = await person("Sara");
    await order(shop, sara.id, day(1), "old@shop.test");
    await order(shop, sara.id, day(9), "sara@shop.test");
    await order(other, sara.id, day(20), "sara@other.test");
    const [ours, theirs] = [
      await file(await asOperatorIn(app, shop, SELLER)),
      await file(await asOperatorIn(app, other, SELLER)),
    ];

    expect(ours.rows).toEqual([
      {
        "First name": "Sara",
        "Last name": "Bruni",
        Email: "sara@shop.test",
        Phone: "",
        "Customer since": day(1).toISOString(),
        "Last seen here": day(9).toISOString(),
        Relations: "commerce.orders 2026-03-01",
        Orders: "2",
      },
    ]);
    expect(theirs.rows).toEqual([
      expect.objectContaining({ Email: "sara@other.test", Orders: "1" }),
    ]);
    for (const hidden of [sara.email!, sara.phone!]) {
      expect(ours.raw, hidden).not.toContain(hidden);
      expect(theirs.raw, hidden).not.toContain(hidden);
    }
    expect(ours.raw).not.toContain("other.test");
    expect(theirs.raw).not.toContain("shop.test");
  });

  it("names nobody without the personal grant, and counts no orders for who may not read them", async () => {
    const sara = await person("Sara");
    await order(shop, sara.id, day(1), "sara@shop.test");
    const { header, raw } = await file(await asOperatorIn(app, shop, ["users:manage"]), {
      reason: undefined,
    });
    expect(header).toEqual(["Customer since", "Last seen here", "Relations"]);
    expect(raw).not.toMatch(/Sara|sara@/);
  });

  it("🔒 is asked for by a grant of its own, and the names by another", async () => {
    const ask = (who: Operator, body: object = {}) =>
      post(who, "/admin/exports/", { definitionKey: KEY, format: "csv", ...body });
    const orders = await asOperatorIn(app, shop, ["orders:manage"]);
    const unknown = await ask(orders);
    expect(unknown.statusCode, unknown.body).toBe(404);
    expect(unknown.json().error.key).toBe("transfer.unknown_definition");
    const reader = await asOperatorIn(app, shop, ["users:read"]);
    const named = await ask(reader, { columns: ["email"], reason: "their addresses" });
    expect(named.statusCode, named.body).toBe(403);
    const seller = await asOperatorIn(app, shop, ["users:manage"]);
    const keys = (await get(seller, "/admin/exports/"))
      .json<{ exporters: { key: string }[] }>()
      .exporters.map(({ key }) => key);
    expect(keys).toContain(KEY);
    // The accounts themselves stay the instance's.
    expect(keys).not.toContain("people.customers");
  });

  it("is audited, with who asked", async () => {
    const seller = await asOperatorIn(app, shop, SELLER);
    await file(seller);
    const entries = await prisma.auditLog.findMany({ where: { actorId: seller.id } });
    expect(entries.map(({ metadata }) => JSON.stringify(metadata)).join()).toContain(KEY);
  });

  it("walks every page once, in the order of the ids", async () => {
    const made = await Promise.all(["A", "B", "C", "D", "E"].map((name) => person(name)));
    for (const { id } of made) await order(shop, id, day(2), "x@shop.test");
    const scope = {
      scope: "all",
      orgScope: "own_org",
      where: {},
      organizationId: shop.id,
      actorId: "x",
    } as never;
    const context = {
      filters: {},
      scope,
      columns: peopleExport.columns,
      batchSize: 2,
      now: new Date(),
    };
    const seen: unknown[] = [];
    let after: string | null = null;
    do {
      const page = await peopleExport.page(context, after);
      seen.push(...page.rows.map((row) => row.firstName));
      after = page.nextCursor;
    } while (after !== null);
    expect(seen).toEqual(
      [...made].sort((a, b) => (a.id < b.id ? -1 : 1)).map((row) => row.firstName),
    );
    expect(await peopleExport.count(context)).toBe(5);
  });
});

describe("POST /admin/saved-views/ — views of the people", () => {
  const save = (who: Operator, query: object, name = "Our Saras") =>
    post(who, "/admin/saved-views/", { resource: "people", name, query });

  it("one is kept, counted, and is what a file is taken of", async () => {
    for (const [name, email] of [
      ["Sara", "s@shop.test"],
      ["Omar", "o@shop.test"],
    ] as const) {
      await order(shop, (await person(name)).id, day(1), email);
    }
    const seller = await asOperatorIn(app, shop, SELLER);
    const saved = await save(seller, { filters: { q: "sara" }, sort: "name" });
    expect(saved.statusCode, saved.body).toBe(201);

    const listed = await get(seller, "/admin/saved-views/?resource=people&withCounts=true");
    expect(listed.json().views).toEqual([expect.objectContaining({ name: "Our Saras", count: 1 })]);
    const taken = await file(seller, { savedViewId: saved.json().id });
    expect(taken.rows.map((row) => row["First name"])).toEqual(["Sara"]);
  });

  it("takes the list's own filters only, from whoever may read the list", async () => {
    const reader = await asOperatorIn(app, shop, ["users:read"]);
    expect((await save(reader, { filters: { q: "sara" } })).statusCode).toBe(201);
    const refused = await save(reader, { filters: { status: "ACTIVE" } }, "By status");
    expect(refused.statusCode).toBe(422);
    expect(refused.body).toContain("query.filters.status");
    const stranger = await asOperatorIn(app, shop, ["content:manage"]);
    expect((await save(stranger, { filters: {} })).statusCode).toBe(403);
    // The accounts' own views are still the instance's.
    const accounts = await post(reader, "/admin/saved-views/", {
      resource: "users",
      name: "Accounts",
      query: {},
    });
    expect(accounts.statusCode).toBe(403);
  });
});
