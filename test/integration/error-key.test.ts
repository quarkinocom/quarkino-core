import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { composeFirstParty } from "../helpers/composition.js";

vi.mock("../../src/services/i18n/locale-settings.js", () => ({
  getEnabledLocales: async () => ["en", "fa"],
  getDefaultLocale: async () => "en",
  isEnabledLocale: async (c: string) => ["en", "fa"].includes(c),
}));

const localePlugin = (await import("../../src/plugins/locale.plugin.js")).default;
const {
  default: errorHandlerPlugin,
  HANDLER_ERROR_KEYS,
  frameworkErrorResponse,
} = await import("../../src/plugins/errorHandler.plugin.js");
const { ConflictError, NotFoundError, RateLimitedError, TooManyOtpRequestsError, ValidationError } =
  await import("../../src/utils/app-error.js");
const { DEFAULT_ERROR_KEYS, DEFAULT_ERROR_KEY_NAMESPACE, errorKeyOf } =
  await import("../../src/i18n/error-keys.js");
const { ERROR_KEYS } = await import("../../src/i18n/error-keys.generated.js");
const { ALL_ERROR_CODES } = await import("../../src/i18n/error-codes.js");
const { errorResponseSchema } = await import("../../src/models/common.schemas.js");
const { messageNamespaceOwners } = await import("../../src/i18n/message-catalog.js");

await composeFirstParty();

/**
 * Every error says which one it is (M80 T80.6).
 *
 * `error.code` is the kind of refusal and was always there; `error.key` is the
 * refusal itself. One small app, one route per branch of the handler, because
 * the claim is about every branch: a branch that forgot the key answers a body
 * the response schema would have to be loosened to let through.
 */
describe("error.key", () => {
  let app: FastifyInstance;
  const listed = new Set(ERROR_KEYS);

  beforeAll(async () => {
    app = Fastify({
      frameworkErrors: frameworkErrorResponse,
      routerOptions: { maxParamLength: 20 },
    });
    await app.register(localePlugin);
    await app.register(errorHandlerPlugin);
    app.addSchema(errorResponseSchema);
    const envelope = {
      response: { "4xx": { $ref: "ErrorResponse#" }, "5xx": { $ref: "ErrorResponse#" } },
    };
    app.get("/keyed", { schema: envelope }, async () => {
      throw new ConflictError({ messageKey: "wallet.insufficient_funds" });
    });
    app.get("/unkeyed", { schema: envelope }, async () => {
      throw new NotFoundError("That thing is not here.");
    });
    app.get("/fields", { schema: envelope }, async () => {
      throw new ValidationError({ email: "validation.required", name: "Too short." });
    });
    app.post(
      "/schema",
      {
        schema: {
          ...envelope,
          body: {
            type: "object",
            required: ["email"],
            additionalProperties: false,
            properties: { email: { type: "string", format: "email" }, age: { type: "integer" } },
          },
        },
      },
      async () => ({ ok: true }),
    );
    app.get("/limited", { schema: envelope }, async (_request, reply) => {
      reply.header("retry-after", "37");
      throw new RateLimitedError();
    });
    app.get("/limited-without-a-window", { schema: envelope }, async () => {
      throw new TooManyOtpRequestsError();
    });
    app.get("/boom", { schema: envelope }, async () => {
      throw new Error("connection to 10.0.0.7:5432 refused for user quarkino");
    });
    app.get("/segment/:id", { schema: envelope }, async () => ({ ok: true }));
    await app.ready();
  });
  afterAll(async () => app.close());

  const errorOf = async (
    url: string,
    init: { method?: "GET" | "POST"; payload?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const res = await app.inject({ method: init.method ?? "GET", url, ...init } as never);
    return { res, error: (res.json() as { error: Record<string, unknown> }).error };
  };

  it("is the key the throw named, under the code of its class (AC1)", async () => {
    const { res, error } = await errorOf("/keyed");
    expect(res.statusCode).toBe(409);
    expect(error).toMatchObject({ code: "CONFLICT", key: "wallet.insufficient_funds" });
  });

  it("is the class's own key when the throw named none", async () => {
    const { error } = await errorOf("/unkeyed");
    expect(error).toMatchObject({
      code: "NOT_FOUND",
      key: "error.not_found",
      message: "That thing is not here.",
    });
  });

  it("is the same in every language while the message is not (AC7)", async () => {
    const en = await errorOf("/keyed");
    const fa = await errorOf("/keyed", { headers: { "accept-language": "fa" } });
    expect(fa.error.key).toBe(en.error.key);
    expect(fa.error.message).not.toBe(en.error.message);
  });

  it("names each rejected field's own key beside its sentence (AC2, a service's refusal)", async () => {
    const { res, error } = await errorOf("/fields");
    expect(res.statusCode).toBe(422);
    expect(error.key).toBe("validation.failed");
    expect(error.details).toEqual({
      fields: { email: "This field is required.", name: "Too short." },
      // A sentence written at the throw names no rejection; it does not become one.
      fieldKeys: { email: "validation.required", name: "validation.invalid" },
    });
  });

  it("names each rejected field's own key beside its sentence (AC2, the request schema's)", async () => {
    const { res, error } = await errorOf("/schema", {
      method: "POST",
      payload: { age: "old", extra: true },
    });
    expect(res.statusCode).toBe(400);
    expect(error).toMatchObject({ code: "REQUEST_VALIDATION", key: "validation.failed" });
    const details = error.details as {
      fields: Record<string, string>;
      fieldKeys: Record<string, string>;
    };
    expect(Object.keys(details.fieldKeys).sort()).toEqual(Object.keys(details.fields).sort());
    expect(details.fieldKeys).toMatchObject({ email: "validation.required" });
    for (const key of Object.values(details.fieldKeys)) expect(key).toMatch(/^validation\./);
  });

  it("repeats Retry-After in the body, and claims no wait the response does not (AC3)", async () => {
    const { res, error } = await errorOf("/limited");
    expect(res.statusCode).toBe(429);
    expect(error).toMatchObject({ code: "RATE_LIMITED", key: "error.rate_limited" });
    expect((error.details as { retryAfterSeconds: number }).retryAfterSeconds).toBe(
      Number(res.headers["retry-after"]),
    );

    const bare = await errorOf("/limited-without-a-window");
    expect(bare.res.statusCode).toBe(429);
    expect(bare.res.headers["retry-after"]).toBeUndefined();
    expect(bare.error.details).toBeUndefined();
  });

  it("🔒 says nothing of an exception nobody expected but that it was one (AC4)", async () => {
    const { res, error } = await errorOf("/boom");
    expect(res.statusCode).toBe(500);
    expect(error.key).toBe("error.internal");
    expect(Object.keys(error).sort()).toEqual(["code", "key", "message"]);
    expect(res.body).not.toMatch(/10\.0\.0\.7|5432|quarkino|refused/);
  });

  it("is set where no handler ran: a route nobody has, and a URL the router refused", async () => {
    const missing = await errorOf("/no-such-route");
    expect(missing.res.statusCode).toBe(404);
    expect(missing.error.key).toBe("error.not_found");

    const long = await errorOf(`/segment/${"a".repeat(40)}`);
    expect(long.res.statusCode).toBe(414);
    expect(long.error).toMatchObject({ code: "URI_TOO_LONG", key: "error.uri_too_long" });
  });

  it("every key a route here answered with is in the published list (AC1)", async () => {
    for (const url of ["/keyed", "/unkeyed", "/fields", "/limited", "/boom", "/no-such-route"]) {
      const { error } = await errorOf(url);
      expect(listed.has(String(error.key)), `${url} answered ${String(error.key)}`).toBe(true);
    }
  });
});

describe("the default keys", () => {
  it("give every registered code exactly one, in the reserved namespace or `validation.failed`", () => {
    expect(Object.keys(DEFAULT_ERROR_KEYS).sort()).toEqual([...ALL_ERROR_CODES].sort());
    for (const key of Object.values(DEFAULT_ERROR_KEYS)) {
      expect(key === "validation.failed" || key.startsWith(`${DEFAULT_ERROR_KEY_NAMESPACE}.`)).toBe(
        true,
      );
    }
  });

  it("reserve a namespace no unit's catalogue owns", () => {
    expect(messageNamespaceOwners().has(DEFAULT_ERROR_KEY_NAMESPACE)).toBe(false);
  });

  it("answer for a code nobody registered with the generic key, never with nothing", () => {
    expect(errorKeyOf({ code: "SOMETHING_NEW" })).toBe("error.internal");
    expect(errorKeyOf({ code: "CONFLICT", messageKey: "wallet.insufficient_funds" })).toBe(
      "wallet.insufficient_funds",
    );
  });

  it("list every key the handler answers with on its own account", () => {
    const listed = new Set(ERROR_KEYS);
    expect(HANDLER_ERROR_KEYS.length).toBeGreaterThan(8);
    for (const row of HANDLER_ERROR_KEYS) expect(listed.has(row.key), row.key).toBe(true);
  });
});
