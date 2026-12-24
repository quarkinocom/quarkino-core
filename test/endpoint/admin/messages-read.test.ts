import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdmin, asAdminWithout, asOperatorIn } from "../../helpers/actors.js";
import { expectError, expectValidationError } from "../../helpers/contract.js";

/**
 * `GET /admin/i18n/messages` and `GET /admin/i18n/messages/{locale}/{key}`
 * (#20 D14, ADR D-012 C): the catalogue browsed in one language, with each
 * message's state, and the instance's overrides that need an operator counted
 * at the head.
 *
 * The states an upgrade leaves behind are made by writing the rows directly,
 * as a release that changed a base or removed a key would find them.
 */

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { loadMessageOverrides } =
  await import("../../../src/services/i18n/message-override-runtime.js");
const { digestOf } = await import("../../../src/services/i18n/message-override-rules.js");
const { baseMessage, catalogKeys, resolveMessage } =
  await import("../../../src/i18n/message-catalog.js");

const BLANK = "message_override.blank";
const TOO_LONG = "message_override.too_long";
const LIMIT = "message_override.limit";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await loadMessageOverrides();
});

const list = (cookie: string | undefined, query: string, headers: Record<string, string> = {}) =>
  app.inject({
    method: "GET",
    url: `/admin/i18n/messages?${query}`,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });

/** One override in each state an operator is told about, and one that is fine. */
async function seedEveryState() {
  await prisma.messageOverride.createMany({
    data: [
      // Written against the base as it is: answers.
      {
        locale: "fa",
        key: BLANK,
        message: "بنویسید.",
        baseDigest: digestOf(baseMessage("fa", BLANK)!),
      },
      // Written against a base that has since changed: still answers.
      {
        locale: "fa",
        key: LIMIT,
        message: "سقف {max} است.",
        baseDigest: digestOf("an older base"),
      },
      // Its key is gone from the catalogue: answers nowhere.
      { locale: "fa", key: "retired.message", message: "قدیمی", baseDigest: "-" },
      // Its placeholders no longer match the base's: the base answers.
      { locale: "fa", key: TOO_LONG, message: "حداکثر {limit}.", baseDigest: "-" },
      // Another language: counted in the summary, not listed under fa.
      {
        locale: "en",
        key: BLANK,
        message: "Write.",
        baseDigest: digestOf(baseMessage("en", BLANK)!),
      },
    ],
  });
  await loadMessageOverrides();
}

describe("GET /admin/i18n/messages — browse the catalogue in one language", () => {
  it("S1 200 — every en key, by key, paged, with the base, the effective text and the placeholders", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    const res = await list(operator.cookie, "locale=fa&pageSize=5");
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const body = res.json();
    const keys = catalogKeys("en").sort();
    expect(body).toMatchObject({
      locale: "fa",
      total: keys.length,
      page: 1,
      pageSize: 5,
      summary: { overrides: 0, outdated: 0, orphaned: 0, invalid: 0 },
    });
    expect(body.items.map((item: { key: string }) => item.key)).toEqual(keys.slice(0, 5));
    for (const item of body.items) {
      expect(item).toMatchObject({ locale: "fa", state: "base", override: null });
      expect(item.english).toBe(baseMessage("en", item.key));
      expect(item.effective).toBe(resolveMessage(item.key, "fa"));
    }
    const page2 = (await list(operator.cookie, "locale=fa&pageSize=5&page=2")).json();
    expect(page2.items.map((item: { key: string }) => item.key)).toEqual(keys.slice(5, 10));
  });

  it("🔴 S2 200 — what an upgrade leaves: each state is answered, counted at the head, and only a sound override answers", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await seedEveryState();
    const res = await list(operator.cookie, "locale=fa&q=message_override.&pageSize=100");
    const body = res.json();
    expect(body.summary).toEqual({ overrides: 5, outdated: 1, orphaned: 1, invalid: 1 });
    const byKey = Object.fromEntries(body.items.map((item: { key: string }) => [item.key, item]));
    expect(byKey[BLANK]).toMatchObject({ state: "overridden", effective: "بنویسید." });
    expect(byKey[LIMIT]).toMatchObject({ state: "outdated", effective: "سقف {max} است." });
    expect(byKey[TOO_LONG]).toMatchObject({
      state: "invalid",
      effective: baseMessage("fa", TOO_LONG),
      override: { message: "حداکثر {limit}." },
    });

    const orphaned = (await list(operator.cookie, "locale=fa&state=orphaned")).json();
    expect(orphaned.total).toBe(1);
    expect(orphaned.items[0]).toMatchObject({
      key: "retired.message",
      unit: null,
      english: null,
      placeholders: [],
      state: "orphaned",
      effective: "retired.message",
    });
  });

  it("S3 200 — filtered by state, by unit and by text", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    await seedEveryState();
    const overridden = (await list(operator.cookie, "locale=fa&state=overridden")).json();
    expect(overridden.items.map((item: { key: string }) => item.key)).toEqual([BLANK]);
    const found = (
      await list(operator.cookie, `locale=fa&q=${encodeURIComponent("بنویسید")}`)
    ).json();
    expect(found.items.map((item: { key: string }) => item.key)).toContain(BLANK);
    const kernel = (await list(operator.cookie, "locale=fa&unit=kernel&pageSize=100")).json();
    expect(kernel.items.length).toBe(100);
    expect(kernel.items.every((item: { unit: string }) => item.unit === "kernel")).toBe(true);
    const nowhere = (await list(operator.cookie, "locale=fa&unit=no_such_unit")).json();
    expect(nowhere).toMatchObject({ total: 0, items: [] });
  });

  it("🔴 S6 200 — another process's writes are seen at once: the rows held are keyed by their fingerprint", async () => {
    // The list holds the decoded rows between requests (measured: decoding
    // 1,000 of them was most of its time). A row written, edited or removed by
    // another process, here straight in the database, must still show on the
    // very next list.
    const operator = await asAdmin(app, ["messages:manage"]);
    const overridden = () =>
      list(operator.cookie, "locale=fa&state=overridden").then((response) => response.json());
    expect((await overridden()).items).toEqual([]);
    const base = baseMessage("fa", BLANK)!;
    const row = await prisma.messageOverride.create({
      data: { locale: "fa", key: BLANK, message: "یکم", baseDigest: digestOf(base) },
    });
    expect(
      (await overridden()).items.map(
        (item: { override: { message: string } }) => item.override.message,
      ),
    ).toEqual(["یکم"]);
    await prisma.messageOverride.update({ where: { id: row.id }, data: { message: "دوم" } });
    expect((await overridden()).items[0].override.message).toBe("دوم");
    await prisma.messageOverride.delete({ where: { id: row.id } });
    expect(await overridden()).toMatchObject({ total: 0, summary: { overrides: 0 } });
  });

  it("S4 422 / 400 — a language this build does not know; no language, an unknown state or field", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    expect(
      expectError(await list(operator.cookie, "locale=xx"), 422, "VALIDATION_FAILED").key,
    ).toBe("message_override.unknown_locale");
    expectValidationError(await list(operator.cookie, ""), "locale");
    expectError(await list(operator.cookie, "locale=fa&state=lost"), 400, "REQUEST_VALIDATION");
    expectError(await list(operator.cookie, "locale=fa&sort=key"), 400, "REQUEST_VALIDATION");
  });

  it("🔒 S5 401 / 403 — no session, no messages:manage, or acting inside a company", async () => {
    expect((await list(undefined, "locale=fa")).statusCode).toBe(401);
    const editor = await asAdminWithout(app, "messages:manage");
    expectError(await list(editor.cookie, "locale=fa"), 403, "FORBIDDEN");
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const tenant = await asOperatorIn(app, company, ["messages:manage"]);
    const res = await list(undefined, "locale=fa", tenant.headers);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("message_override.instance_only");
  });
});

describe("GET /admin/i18n/messages/{locale}/{key} — one message", () => {
  const one = (cookie: string | undefined, locale: string, key: string) =>
    app.inject({
      method: "GET",
      url: `/admin/i18n/messages/${locale}/${key}`,
      headers: cookie ? { cookie } : {},
    });

  it("S1 200 — a base message, an overridden one with who wrote it, and an orphaned one", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    expect((await one(operator.cookie, "fa", TOO_LONG)).json()).toMatchObject({
      key: TOO_LONG,
      state: "base",
      placeholders: ["max"],
      base: baseMessage("fa", TOO_LONG),
    });
    await prisma.messageOverride.create({
      data: {
        locale: "fa",
        key: BLANK,
        message: "بنویسید.",
        baseDigest: digestOf(baseMessage("fa", BLANK)!),
        updatedById: operator.id,
      },
    });
    await loadMessageOverrides();
    const overridden = (await one(operator.cookie, "fa", BLANK)).json();
    expect(overridden).toMatchObject({ state: "overridden", effective: "بنویسید." });
    expect(overridden.override.updatedBy).toMatchObject({ id: operator.id });

    await prisma.messageOverride.create({
      data: { locale: "fa", key: "retired.message", message: "قدیمی", baseDigest: "-" },
    });
    expect((await one(operator.cookie, "fa", "retired.message")).json().state).toBe("orphaned");
  });

  it("S2 404 / 422 — a key neither the catalogue nor an override has; a language this build does not know", async () => {
    const operator = await asAdmin(app, ["messages:manage"]);
    expect(
      expectError(await one(operator.cookie, "fa", "nothing.here"), 404, "NOT_FOUND").key,
    ).toBe("message_override.unknown_key");
    expect(expectError(await one(operator.cookie, "xx", BLANK), 422, "VALIDATION_FAILED").key).toBe(
      "message_override.unknown_locale",
    );
  });

  it("🔒 S3 401 / 403 — no session, or no messages:manage", async () => {
    expect((await one(undefined, "fa", BLANK)).statusCode).toBe(401);
    const editor = await asAdminWithout(app, "messages:manage");
    expectError(await one(editor.cookie, "fa", BLANK), 403, "FORBIDDEN");
  });
});
