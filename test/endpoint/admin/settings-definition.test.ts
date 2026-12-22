import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { makeQueueMocks } from "../../helpers/queue-mocks.js";

const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { asDeveloper } = await import("../../helpers/actors.js");
const { expectError } = await import("../../helpers/contract.js");
const { expectPersisted } = await import("../../helpers/round-trip.js");
const { bustLocaleConfigCache } = await import("../../../src/lib/cache/locale-cache.js");

let app: FastifyInstance;
let cookie: string;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
// The languages a test saves are rows, and cached in Redis for a minute, and the
// next file of this worker would answer in them.
afterAll(async () => {
  await resetDatabase();
  await bustLocaleConfigCache();
  await app.close();
});
afterEach(async () => bustLocaleConfigCache());
beforeEach(async () => {
  await resetDatabase();
  await bustLocaleConfigCache();
  cookie = (await asDeveloper(app)).cookie!;
});

const patch = (key: string, payload: Record<string, unknown>) =>
  app.inject({ method: "PATCH", url: `/admin/settings/${key}`, headers: { cookie }, payload });
const seed = (key: string, over: Record<string, unknown> = {}) =>
  prisma.setting.create({
    data: { key, group: "general", label: key, type: "TEXT", value: "v", ...over } as never,
  });

describe("PATCH /admin/settings/{key} — F-330: the group is not part of an update", () => {
  it("🔴 F-330: moving a setting to another group is refused, naming `group`", async () => {
    await seed("shop_note", { group: "general" });
    const res = await patch("shop_note", { group: "seo" });
    expect(expectError(res, 422, "VALIDATION_FAILED").details?.fieldKeys).toEqual({
      group: "settings.group_cannot_change",
    });
    await expectPersisted("setting", { key: "shop_note" }, { group: "general" });
  });

  it("naming the group it already has is not a move", async () => {
    await seed("shop_note", { group: "general" });
    const res = await patch("shop_note", { group: "general", label: "A note" });
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe("PATCH /admin/settings/{key} — F-331: a new type or config is held against the stored value", () => {
  it("🔴 F-331: a text value cannot become a NUMBER", async () => {
    await seed("shop_note", { type: "TEXT", value: "not a number" });
    const res = await patch("shop_note", { type: "NUMBER" });
    expect(expectError(res, 422, "VALIDATION_FAILED").details?.fieldKeys).toHaveProperty("value");
    await expectPersisted("setting", { key: "shop_note" }, { type: "TEXT" });
  });

  it("🔴 F-331: a config that leaves the stored value outside it is refused", async () => {
    await seed("shop_mood", {
      type: "SELECT",
      value: "calm",
      config: { options: [{ value: "calm" }, { value: "busy" }] },
    });
    const res = await patch("shop_mood", { config: { options: [{ value: "busy" }] } });
    expect(expectError(res, 422, "VALIDATION_FAILED").details?.fieldKeys).toHaveProperty("value");
    const kept = await prisma.setting.findUniqueOrThrow({ where: { key: "shop_mood" } });
    expect(kept.config).toEqual({ options: [{ value: "calm" }, { value: "busy" }] });
  });

  it("a type the stored value still fits is accepted", async () => {
    await seed("shop_limit", { type: "TEXT", value: "12" });
    const res = await patch("shop_limit", { type: "NUMBER" });
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe("PATCH /admin/settings/{key} — F-332: the active languages are a list of known codes", () => {
  const locales = (value: string) => patch("i18n_active_locales", { value });
  const seedLocales = async () => {
    await seed("i18n_active_locales", { group: "locales", value: JSON.stringify(["en", "fa"]) });
    await seed("i18n_default_locale", { group: "locales", type: "TEXT", value: "fa" });
  };

  it("🔴 F-332: a value that is not a JSON list is refused", async () => {
    await seedLocales();
    for (const bad of ['["en",', '{"en":true}', "en,fa"]) {
      const res = await locales(bad);
      expect(
        expectError(res, 422, "VALIDATION_FAILED").details?.fieldKeys,
        `${bad} was stored`,
      ).toHaveProperty("value");
    }
    await expectPersisted(
      "setting",
      { key: "i18n_active_locales" },
      { value: JSON.stringify(["en", "fa"]) },
    );
  });

  it("🔴 F-332: an unknown code, an empty list, or a list without the default is refused", async () => {
    await seedLocales();
    for (const bad of [JSON.stringify(["en", "farsi"]), "[]", JSON.stringify(["en"])]) {
      const res = await locales(bad);
      expect(
        expectError(res, 422, "VALIDATION_FAILED").details?.fieldKeys,
        `${bad} was stored`,
      ).toHaveProperty("value");
    }
  });

  it("a list of known codes that holds the default is saved", async () => {
    await seedLocales();
    const res = await locales(JSON.stringify(["fa"]));
    expect(res.statusCode, res.body).toBe(200);
  });
});
