import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../../helpers/actors.js";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

/**
 * The audit log's actions by name in the reader's language (#20 D14, D-012 G;
 * backlog 1474). The row keeps the key; the response adds its name.
 */

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");

let app: FastifyInstance;
let cookie: string;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => {
  await resetDatabase();
  await app.close();
});
beforeEach(async () => {
  await resetDatabase();
  const user = await prisma.user.create({ data: { email: "sa@x.co", role: "ADMIN" } });
  await giveSystemRole(user.id, "super_admin");
  cookie = `access_token=${app.jwt.sign({ userId: user.id })}`;
});

const seed = (action: string) =>
  prisma.auditLog.create({ data: { action, targetType: "user", targetId: "x", metadata: {} } });
const get = (url: string, locale: string) =>
  app.inject({ method: "GET", url, headers: { cookie, "accept-language": locale } });

interface Log {
  id: string;
  action: string;
  actionLabel: string;
  actionLabelKey: string | null;
}

describe("GET /admin/audit-logs/ — the actions by name in the reader's language", () => {
  it("🔴 L1 — the list names each action in Persian in fa and in English in en, with its key", async () => {
    await seed("user.deactivate");
    await seed("bulk.entries.publish");
    await seed("retired.thing.done");

    const fa = (await get("/admin/audit-logs/", "fa")).json().logs as Log[];
    const by = (logs: Log[], action: string) => logs.find((l) => l.action === action)!;
    expect(by(fa, "user.deactivate")).toMatchObject({
      actionLabel: "غیرفعال‌سازی کاربر",
      actionLabelKey: "kernel_audit.user.deactivate",
    });
    // The bulk family is named by the bulk action it records.
    expect(by(fa, "bulk.entries.publish")).toMatchObject({
      actionLabel: "انتشار",
      actionLabelKey: "admin.bulk_label.entries.publish",
    });
    // An action nothing declares any more: its key, and no message.
    expect(by(fa, "retired.thing.done")).toMatchObject({
      actionLabel: "retired.thing.done",
      actionLabelKey: null,
    });

    const en = (await get("/admin/audit-logs/", "en")).json().logs as Log[];
    expect(by(en, "user.deactivate").actionLabel).toBe("User deactivate");
  });

  it("🔴 L1 — one entry names its action the same way", async () => {
    const row = await seed("order.refund");
    const one = await get(`/admin/audit-logs/${row.id}`, "fa");
    expect(one.statusCode).toBe(200);
    expect(one.json().log).toMatchObject({
      action: "order.refund",
      actionLabel: "بازپرداخت سفارش",
      actionLabelKey: "kernel_audit.order.refund",
    });
  });
});

describe("GET /admin/audit-logs/actions — the filter's codes by name (#368)", () => {
  interface Vocabulary {
    actions: string[];
    actionLabels: Omit<Log, "id">[];
  }

  it("🔴 names every code, in the order of the codes, as a row of that action is named", async () => {
    await seed("user.deactivate");
    const row = ((await get("/admin/audit-logs/", "fa")).json().logs as Log[])[0]!;
    const res = await get("/admin/audit-logs/actions", "fa");
    expect(res.statusCode).toBe(200);
    const { actions, actionLabels } = res.json() as Vocabulary;
    expect(actionLabels.map((each) => each.action)).toEqual(actions);
    expect(actionLabels.find((each) => each.action === "user.deactivate")).toEqual({
      action: row.action,
      actionLabel: row.actionLabel,
      actionLabelKey: row.actionLabelKey,
    });
    const en = (await get("/admin/audit-logs/actions", "en")).json() as Vocabulary;
    expect(en.actionLabels.find((each) => each.action === "user.deactivate")!.actionLabel).toBe(
      "User deactivate",
    );
  });
});

describe("GET /admin/support-visits/{visitId} — what was done, by name (#368)", () => {
  it("🔴 names each act of a visit as the audit log does", async () => {
    const operator = await prisma.user.create({ data: { email: "op@x.co", role: "ADMIN" } });
    const subject = await prisma.user.create({ data: { email: "cu@x.co" } });
    const inside = { impersonationVisitId: "visit-1", impersonatorId: operator.id };
    await prisma.auditLog.create({
      data: {
        action: "impersonation.start",
        actorId: operator.id,
        targetType: "user",
        targetId: subject.id,
        impersonationVisitId: "visit-1",
      },
    });
    for (const action of ["user.deactivate", "retired.thing.done"]) {
      await prisma.auditLog.create({
        data: { action, actorId: subject.id, targetType: "user", targetId: subject.id, ...inside },
      });
    }
    const res = await get("/admin/support-visits/visit-1", "fa");
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const acts = res.json().actions as Log[];
    expect(acts.find((act) => act.action === "user.deactivate")).toMatchObject({
      actionLabel: "غیرفعال‌سازی کاربر",
      actionLabelKey: "kernel_audit.user.deactivate",
    });
    expect(acts.find((act) => act.action === "retired.thing.done")).toMatchObject({
      actionLabel: "retired.thing.done",
      actionLabelKey: null,
    });
  });
});
