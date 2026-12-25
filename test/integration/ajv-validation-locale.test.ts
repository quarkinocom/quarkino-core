import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

vi.mock("../../src/services/i18n/locale-settings.js", () => ({
  getEnabledLocales: async () => ["en", "fa"],
  getDefaultLocale: async () => "en",
  isEnabledLocale: async (c: string) => ["en", "fa"].includes(c),
}));

const localePlugin = (await import("../../src/plugins/locale.plugin.js")).default;
const errorHandlerPlugin = (await import("../../src/plugins/errorHandler.plugin.js")).default;

/** M27 T27.5 — AJV request-validation field messages localize via keyword keys. */
describe("AJV validation localization", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify();
    await app.register(localePlugin);
    await app.register(errorHandlerPlugin);
    app.post(
      "/v",
      {
        schema: {
          body: {
            type: "object",
            required: ["email", "role"],
            additionalProperties: false,
            properties: {
              email: { type: "string" },
              name: { type: "string", minLength: 3 },
              role: { type: "string", enum: ["a", "b"] },
              age: { type: "integer", minimum: 18 },
            },
          },
        },
      },
      async () => ({ ok: true }),
    );
    await app.ready();
  });
  afterAll(async () => app.close());

  const post = (payload: Record<string, unknown>, locale: string) =>
    app.inject({ method: "POST", url: `/v?locale=${locale}`, payload });

  it("localizes 'required' and keeps code/status", async () => {
    const res = await post({ role: "a" }, "fa");
    expect(res.statusCode).toBe(400);
    const body = res.json();
    expect(body.error.code).toBe("REQUEST_VALIDATION");
    expect(body.error.details.fields.email).toBe("این فیلد الزامی است.");
    // en control
    expect((await post({ role: "a" }, "en")).json().error.details.fields.email).toBe(
      "This field is required.",
    );
  });

  it("localizes 'minLength' with the {limit} param", async () => {
    const res = await post({ email: "x@y.com", role: "a", name: "ab" }, "fa");
    expect(res.json().error.details.fields.name).toBe("باید حداقل 3 کاراکتر باشد.");
  });

  it("localizes 'enum' with the allowed values", async () => {
    const res = await post({ email: "x@y.com", role: "z" }, "fa");
    expect(res.json().error.details.fields.role).toBe("باید یکی از این مقادیر باشد: a, b.");
  });

  it("localizes 'minimum' with the {limit} param", async () => {
    const res = await post({ email: "x@y.com", role: "a", age: 5 }, "fa");
    expect(res.json().error.details.fields.age).toBe("باید حداقل 18 باشد.");
  });

  it("field paths stay machine identifiers (no localized labels leak)", async () => {
    const res = await post({ email: "x@y.com", role: "a", name: "ab" }, "en");
    // The key is the field path `name`, not a human label.
    expect(Object.keys(res.json().error.details.fields)).toEqual(["name"]);
  });

  it("names a type and a format in the reader's words, not as the schema spells them (#221)", async () => {
    // «باید از نوع integer باشد» was what a Persian operator was told.
    const fa = (await post({ email: "a@b.c", role: "a", age: "old" }, "fa")).json();
    expect(fa.error.details.fields.age).toBe("باید عدد صحیح باشد.");
    const en = (await post({ email: "a@b.c", role: "a", age: "old" }, "en")).json();
    expect(en.error.details.fields.age).toBe("Must be a whole number.");
  });

  it("the sentence above the fields is in the reader's language too (#221)", async () => {
    const fa = (await post({ role: "a" }, "fa")).json();
    expect(fa.error.message).toMatch(/[\u0600-\u06FF]/);
  });
});
