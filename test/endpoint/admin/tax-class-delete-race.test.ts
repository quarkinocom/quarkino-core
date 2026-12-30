import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "../../../src/generated/prisma/client.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
const { makeQueueMocks } = await import("../../helpers/queue-mocks.js");
Object.assign(queues, makeQueueMocks());
vi.mock("../../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asAdmin } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");

/**
 * A tax class deleted while something is being saved with it (#356).
 *
 * A product and a shipping method hold the class's key, which no foreign key
 * guards. Each pair is met at the class's own row lock, in both orders: one side
 * is held open here, the other is a real request that has to come and wait.
 */

let app: FastifyInstance;
let cookie: string;
let classId: string;
let typeId: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  cookie = (await asAdmin(app)).cookie;
  classId = (
    await prisma.taxClass.create({ data: { key: "books", name: "Books", kind: "STANDARD" } })
  ).id;
  const type = await prisma.contentType.create({
    data: { key: "product", name: "Product", kind: "COLLECTION" },
  });
  const field = await prisma.contentFieldDefinition.create({
    data: { key: "tax_class", label: "Tax class", type: "TEXT" },
  });
  await prisma.contentTypeField.create({ data: { contentTypeId: type.id, fieldId: field.id } });
  typeId = type.id;
});

const call = (method: "PATCH" | "PUT" | "DELETE" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
type Answer = Awaited<ReturnType<typeof call>>;

/** `request`, sent while `held`'s transaction is open and answered after it commits. */
async function whileHeld(
  held: (tx: Prisma.TransactionClient) => Promise<unknown>,
  request: () => Promise<Answer>,
): Promise<Answer> {
  let pending!: Promise<Answer>;
  await prisma.$transaction(
    async (tx) => {
      await held(tx);
      pending = request();
      void pending.then(() => undefined);
      await vi.waitFor(
        async () => {
          const waiting = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          expect(waiting[0]?.n, "the request never came to wait for the class").toBe(1);
        },
        { timeout: 5000, interval: 20 },
      );
    },
    { timeout: 10_000 },
  );
  return pending;
}

const deleteOpen = (tx: Prisma.TransactionClient) => tx.taxClass.delete({ where: { id: classId } });
const entry = (slug: string, data: object) =>
  call("POST", "/admin/entries", { contentTypeId: typeId, title: slug, slug, data });
const method = {
  key: "post",
  title: "Post",
  taxClassKey: "books",
};

describe("the delete is first: what is saved with the class is refused", () => {
  it("🔴 a new product", async () => {
    const answer = await whileHeld(deleteOpen, () => entry("novel", { tax_class: "books" }));
    expectError(answer, 422);
    expect(answer.json().error.details.fields).toHaveProperty("tax_class");
    expect(await prisma.entry.count()).toBe(0);
  });

  it("🔴 an edit of a product", async () => {
    const made = (await entry("novel", {})).json().entry as { id: string };
    const answer = await whileHeld(deleteOpen, () =>
      call("PATCH", `/admin/entries/${made.id}`, { data: { tax_class: "books" } }),
    );
    expectError(answer, 422);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: made.id } })).data).toEqual({
      tax_class: null,
    });
  });

  it("🔴 a shipping method", async () => {
    const answer = await whileHeld(deleteOpen, () =>
      call("POST", "/admin/shipping/methods", method),
    );
    expectError(answer, 422);
    expect(await prisma.shippingMethod.count()).toBe(0);
  });
});

describe("PUT /admin/content-types/{key}/sale-rules, while its class is deleted", () => {
  it("🔴 the type keeps no name of a class that is gone", async () => {
    const answer = await whileHeld(deleteOpen, () =>
      call("PUT", "/admin/content-types/product/sale-rules", {
        values: { tax_behavior: "INCLUSIVE", tax_class: "books" },
      }),
    );
    expectError(answer, 422);
    expect(answer.json().error.details.fields).toHaveProperty("tax_class");
    const type = await prisma.contentType.findUniqueOrThrow({ where: { id: typeId } });
    expect(JSON.stringify(type.config ?? {})).not.toContain("books");
  });
});

describe("the save is first: the delete counts it", () => {
  const hold = (tx: Prisma.TransactionClient) =>
    tx.$queryRaw`SELECT 1 FROM "tax_classes" WHERE "id" = ${classId} FOR KEY SHARE`;

  it.each([
    [
      "products",
      (tx: Prisma.TransactionClient) =>
        tx.entry.create({
          data: {
            organizationId: "org_root",
            contentTypeId: typeId,
            title: "Novel",
            slug: "novel",
            urlEncode: "novel",
            data: { tax_class: "books" },
          },
        }),
    ],
    [
      "shippingMethods",
      (tx: Prisma.TransactionClient) => tx.shippingMethod.create({ data: method }),
    ],
  ])("🔴 %s: 409, and the class stays", async (blocker, save) => {
    const answer = await whileHeld(
      async (tx) => {
        await hold(tx);
        await save(tx);
      },
      () => call("DELETE", `/admin/tax/classes/${classId}`),
    );
    expectError(answer, 409);
    expect(answer.json().error.details.uses).toMatchObject({ [blocker]: 1 });
    expect(await prisma.taxClass.count({ where: { id: classId } })).toBe(1);
  });
});

describe("POST /admin/entries/{id}/versions/{versionId}/rollback", () => {
  it("🔴 a version naming a class deleted since is refused", async () => {
    const made = (await entry("novel", { tax_class: "books" })).json().entry as { id: string };
    await call("PATCH", `/admin/entries/${made.id}`, { data: {} });
    const version = await prisma.entryVersion.findFirstOrThrow({
      where: { entryId: made.id },
      orderBy: { createdAt: "asc" },
    });
    expect((await call("DELETE", `/admin/tax/classes/${classId}`)).statusCode).toBe(204);
    const back = await call("POST", `/admin/entries/${made.id}/versions/${version.id}/rollback`);
    expectError(back, 422);
    expect((await prisma.entry.findUniqueOrThrow({ where: { id: made.id } })).data).toEqual({
      tax_class: null,
    });
  });
});
