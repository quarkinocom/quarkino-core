import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";

/** Round 2 of #13, sale rules. */
vi.mock("../../src/lib/queue/queues.js", async () => {
  const { makeQueueMocks } = await import("../helpers/queue-mocks.js");
  return makeQueueMocks();
});
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");

let app: FastifyInstance;
let superAdmin: string;
let fulfillment: string;
let typeId: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  vi.clearAllMocks();
  const root = await prisma.user.create({ data: { email: "root@x.com", role: "ADMIN" } });
  await giveSystemRole(root.id, "super_admin");
  const ops = await prisma.user.create({ data: { email: "ops@x.com", role: "ADMIN" } });
  await giveSystemRole(ops.id, "fulfillment");
  superAdmin = `access_token=${app.jwt.sign({ userId: root.id })}`;
  fulfillment = `access_token=${app.jwt.sign({ userId: ops.id })}`;
  typeId = (
    await prisma.contentType.create({
      data: { key: "product", name: "Product", kind: "COLLECTION", isRoutable: true },
    })
  ).id;
});

const get = (cookie: string) =>
  app.inject({
    method: "GET",
    url: "/admin/content-types/product/sale-rules",
    headers: { cookie },
  });
const put = (cookie: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "PUT",
    url: "/admin/content-types/product/sale-rules",
    headers: { cookie },
    payload,
  });
const preview = (cookie: string, payload: Record<string, unknown>) =>
  app.inject({
    method: "POST",
    url: "/admin/content-types/product/sale-rules/preview",
    headers: { cookie },
    payload,
  });
const storedValues = async () =>
  (
    (await prisma.contentType.findUniqueOrThrow({ where: { id: typeId } })).config as {
      sale?: { values?: Record<string, unknown> };
    } | null
  )?.sale?.values ?? {};

describe("PUT /admin/content-types/{key}/sale-rules — F-356: back to inherited", () => {
  it("🔴 F-356: a null removes the type's override, so the rule inherits again", async () => {
    const set = await put(superAdmin, { values: { reserve_ttl_hours: 72 } });
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json().values.reserve_ttl_hours).toBe(72);
    expect(set.json().source.reserve_ttl_hours).toBe("type");

    const unset = await put(superAdmin, { values: { reserve_ttl_hours: null } });
    expect(unset.statusCode, unset.body).toBe(200);
    expect(unset.json().values.reserve_ttl_hours).toBe(48);
    expect(unset.json().source.reserve_ttl_hours, "the null was stored as a value").not.toBe(
      "type",
    );
    expect(await storedValues()).not.toHaveProperty("reserve_ttl_hours");

    const audit = await prisma.auditLog.findMany({ where: { action: "sale_rules.update" } });
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit[1]?.metadata)).toContain("reserve_ttl_hours");
  });

  it("F-356: the preview shows the inherited value an unset would leave", async () => {
    await put(superAdmin, { values: { reserve_ttl_hours: 72 } });
    const res = await preview(superAdmin, { values: { reserve_ttl_hours: null } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().after.values.reserve_ttl_hours).toBe(48);
    expect(res.json().after.source.reserve_ttl_hours).not.toBe("type");
    expect(await storedValues(), "a preview wrote").toHaveProperty("reserve_ttl_hours", 72);
  });

  it("F-356: a null for a key that is not a rule is still refused", async () => {
    const res = await put(superAdmin, { values: { no_such_rule: null } });
    expect(res.statusCode, res.body).toBe(422);
  });
});

describe("PUT /admin/content-types/{key}/sale-rules — F-604: lists compare by value", () => {
  it("🔴 F-604: a list sent unchanged is no change, in the audit row too", async () => {
    const first = await put(superAdmin, { values: { payment_methods: ["card", "bank_transfer"] } });
    expect(first.statusCode, first.body).toBe(200);
    const again = await put(superAdmin, { values: { payment_methods: ["card", "bank_transfer"] } });
    expect(again.statusCode, again.body).toBe(200);
    const rows = await prisma.auditLog.findMany({
      where: { action: "sale_rules.update" },
      orderBy: { createdAt: "asc" },
    });
    expect(rows).toHaveLength(2);
    expect(
      (rows[1]?.metadata as { changes: unknown[] }).changes,
      "an unchanged list is a change",
    ).toEqual([]);

    const dry = await preview(superAdmin, {
      values: { payment_methods: ["card", "bank_transfer"] },
    });
    expect(dry.json().changes).toEqual([]);
  });
});

describe("GET /admin/content-types/{key}/sale-rules — F-605: the rules without a panel", () => {
  it("🔴 F-605: a reader without the settings capability does not get them in values", async () => {
    const legacy = ["shipping_vat_inclusive", "checkout_auto_reserve", "consent_doc_version"];
    const privileged = (await get(superAdmin)).json();
    for (const key of legacy) {
      expect(privileged.values, `the instance's own team reads ${key}`).toHaveProperty(key);
    }
    const reader = (await get(fulfillment)).json();
    for (const key of legacy) {
      expect(reader.values, `${key} reached a reader without settings:manage`).not.toHaveProperty(
        key,
      );
      expect(reader.source).not.toHaveProperty(key);
    }
  });
});

describe("PUT /admin/content-types/{key}/sale-rules — F-606: one audit target", () => {
  it("🔴 F-606: the sale-rules audit row targets the type's id, as the type's own config audit does", async () => {
    await put(superAdmin, { values: { reserve_ttl_hours: 72 } });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: "sale_rules.update" } });
    expect(row.targetId).toBe(typeId);
    expect(row.targetType).toBe("content_type");
  });
});
