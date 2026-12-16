import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { composeFirstParty } from "../helpers/composition.js";

// Pure locale set (en+fa, en default) — no DB/Redis needed for this handler test.
vi.mock("../../src/services/i18n/locale-settings.js", () => ({
  getEnabledLocales: async () => ["en", "fa"],
  getDefaultLocale: async () => "en",
  isEnabledLocale: async (c: string) => ["en", "fa"].includes(c),
}));

const localePlugin = (await import("../../src/plugins/locale.plugin.js")).default;
const errorHandlerPlugin = (await import("../../src/plugins/errorHandler.plugin.js")).default;
const { NotFoundError, ValidationError } = await import("../../src/utils/app-error.js");
const { registerCatalog } = await import("../../src/i18n/message-catalog.js");

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/** M27 T27.4 — AppError messageKey + handler wiring + localized details.fields. */
describe("error message-key localization", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    registerCatalog("en", {
      "user.not_found": "That user does not exist.",
      "coupon.min_subtotal": "Spend at least {amount} to use this code.",
      "validation.required": "This field is required.",
    });
    registerCatalog("fa", {
      "user.not_found": "چنین کاربری وجود ندارد.",
      "coupon.min_subtotal": "برای استفاده از این کد حداقل {amount} خرید کنید.",
      "validation.required": "این فیلد الزامی است.",
    });

    app = Fastify();
    await app.register(localePlugin);
    await app.register(errorHandlerPlugin);
    app.get("/keyed", async () => {
      throw new NotFoundError({ messageKey: "user.not_found" });
    });
    app.get("/keyed-params", async () => {
      throw new NotFoundError({ messageKey: "coupon.min_subtotal", params: { amount: "€50" } });
    });
    app.get("/unkeyed", async () => {
      throw new NotFoundError("User not found.");
    });
    app.get("/valid", async () => {
      throw new ValidationError({ email: "validation.required", name: "Too short." });
    });
    await app.ready();
  });
  afterAll(async () => app.close());

  const get = (url: string, locale?: string) =>
    app.inject({ method: "GET", url: locale ? `${url}?locale=${locale}` : url });

  it("localizes a keyed throw; code stays stable", async () => {
    const fa = await get("/keyed", "fa");
    expect(fa.statusCode).toBe(404);
    expect(fa.json().error).toMatchObject({
      code: "NOT_FOUND",
      message: "چنین کاربری وجود ندارد.",
    });
    const en = await get("/keyed", "en");
    expect(en.json().error.message).toBe("That user does not exist.");
  });

  it("interpolates messageParams into the resolved message", async () => {
    const fa = await get("/keyed-params", "fa");
    expect(fa.json().error.message).toBe("برای استفاده از این کد حداقل €50 خرید کنید.");
    const en = await get("/keyed-params", "en");
    expect(en.json().error.message).toBe("Spend at least €50 to use this code.");
  });

  it("leaves an unkeyed throw unchanged (English), same code", async () => {
    const res = await get("/unkeyed", "fa");
    expect(res.json().error).toMatchObject({ code: "NOT_FOUND", message: "User not found." });
  });

  it("localizes details.fields values that are keys, passes plain strings through", async () => {
    const res = await get("/valid", "fa");
    expect(res.statusCode).toBe(422);
    expect(res.json().error.details.fields).toEqual({
      email: "این فیلد الزامی است.", // key → localized
      name: "Too short.", // plain string → unchanged
    });
  });
});
