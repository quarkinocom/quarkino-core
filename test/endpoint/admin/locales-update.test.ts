import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { asAdmin, asAdminWithout, asOperatorIn } from "../../helpers/actors.js";
import { expectError, expectValidationError } from "../../helpers/contract.js";
import { expectPersisted, expectRowCount } from "../../helpers/round-trip.js";

/**
 * `PUT /admin/i18n/locales` (D-012 D): the enabled languages and the default,
 * changed together in one transaction and held to each other.
 *
 * The two settings it writes can still be written one by one through the
 * settings PATCH; that door is held to the same rule (`localePairProblem`),
 * and S9 asserts both refuse the same thing.
 */

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");

const URL = "/admin/i18n/locales";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustLocaleConfig();
});

const put = (cookie: string | undefined, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({
    method: "PUT",
    url: URL,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
    payload: payload as object,
  });

const stored = async (key: string) =>
  (await prisma.setting.findUnique({ where: { key } }))?.value ?? null;

describe("PUT /admin/i18n/locales — enable languages and choose the default", () => {
  it("S1 200 — a Persian-only shop: both settings change, the answer and a re-read agree", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    const res = await put(developer.cookie, { enabled: ["fa"], default: "fa" });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(res.json()).toMatchObject({ enabled: ["fa"], default: "fa", fallback: "en" });

    await expectPersisted("setting", { key: "i18n_active_locales" }, { group: "locales" });
    expect(JSON.parse(String(await stored("i18n_active_locales")))).toEqual(["fa"]);
    expect(await stored("i18n_default_locale")).toBe("fa");
    // The storefront's brand default moves with it, at the instance's level.
    expect(await stored("default_locale")).toBe("fa");

    const reread = await app.inject({
      method: "GET",
      url: URL,
      headers: { cookie: developer.cookie },
    });
    expect(reread.json()).toMatchObject({ enabled: ["fa"], default: "fa" });
    // The negotiation follows at once: the cache was busted, not left to expire.
    const config = await app.inject({ method: "GET", url: "/config/" });
    expect(config.headers["content-language"]).toBe("fa");
  });

  it("S2 200 — another order and a duplicate: the order is kept, the duplicate dropped", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    const res = await put(developer.cookie, { enabled: ["fa", "en", "fa"], default: "en" });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(String(await stored("i18n_active_locales")))).toEqual(["fa", "en"]);
    expect(await stored("i18n_default_locale")).toBe("en");
  });

  it("S3 — each changed setting writes its history and its audit row; an unchanged write writes neither", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    await put(developer.cookie, { enabled: ["en", "fa"], default: "fa" });
    const audits = await prisma.auditLog.findMany({
      where: { action: "setting.update", targetType: "setting" },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((row) => row.targetId).sort()).toEqual(
      ["default_locale", "i18n_active_locales", "i18n_default_locale"].sort(),
    );
    const changes = await prisma.changeRecord.count({ where: { targetType: "setting" } });
    expect(changes).toBe(3);

    await put(developer.cookie, { enabled: ["en", "fa"], default: "fa" });
    await expectRowCount("auditLog", { action: "setting.update" }, 3);
    expect(await prisma.changeRecord.count({ where: { targetType: "setting" } })).toBe(3);
  });

  it("🔴 S4 422 — a default outside the enabled set changes nothing", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    const res = await put(developer.cookie, { enabled: ["en"], default: "fa" });
    const envelope = expectError(res, 422, "VALIDATION_FAILED");
    expect(envelope.key).toBe("locale.default_not_enabled");
    expect(envelope.details?.fieldKeys).toEqual({ default: "locale.default_not_enabled" });
    await expectRowCount(
      "setting",
      { key: { in: ["i18n_active_locales", "i18n_default_locale"] } },
      0,
    );
  });

  it("S5 422 — a language this build does not know", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    const envelope = expectError(
      await put(developer.cookie, { enabled: ["en", "xx"], default: "en" }),
      422,
      "VALIDATION_FAILED",
    );
    expect(envelope.key).toBe("settings.locales_unknown");
    expect(envelope.details?.fieldKeys).toEqual({ enabled: "settings.locales_unknown" });
  });

  it("S6 400 — an empty set, a missing default, an unexpected field", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    expectValidationError(await put(developer.cookie, { enabled: [], default: "en" }), "enabled");
    expectValidationError(await put(developer.cookie, { enabled: ["en"] }), "default");
    expectError(
      await put(developer.cookie, { enabled: ["en"], default: "en", extra: true }),
      400,
      "REQUEST_VALIDATION",
    );
  });

  it("S7 401 — no session answers 401 whatever the body", async () => {
    const res = await put(undefined, { nonsense: 1 });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.details?.fields).toBeUndefined();
  });

  it("🔒 S8 403 — without locales:manage, or acting inside a company", async () => {
    const operator = await asAdminWithout(app, "locales:manage");
    expectError(await put(operator.cookie, { enabled: ["fa"], default: "fa" }), 403, "FORBIDDEN");
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const tenant = await asOperatorIn(app, company, ["locales:manage"]);
    const res = await put(tenant.cookie, { enabled: ["fa"], default: "fa" }, tenant.headers);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("locale.instance_only");
    await expectRowCount("setting", { key: "i18n_active_locales" }, 0);
  });

  it("🔴 S9 — the settings PATCH refuses a default that is not enabled, as this door does", async () => {
    const developer = await asAdmin(app, ["settings:manage", "locales:manage"]);
    await put(developer.cookie, { enabled: ["en"], default: "en" });
    const res = await app.inject({
      method: "PATCH",
      url: "/admin/settings/i18n_default_locale",
      headers: { cookie: developer.cookie },
      payload: { value: "fa" },
    });
    expect(expectError(res, 422, "VALIDATION_FAILED").key).toBe("locale.default_not_enabled");
    expect(await stored("i18n_default_locale")).toBe("en");

    await put(developer.cookie, { enabled: ["en", "fa"], default: "en" });
    const allowed = await app.inject({
      method: "PATCH",
      url: "/admin/settings/i18n_default_locale",
      headers: { cookie: developer.cookie },
      payload: { value: "fa" },
    });
    expect(allowed.statusCode, allowed.body.slice(0, 200)).toBe(200);
    expect(await stored("i18n_default_locale")).toBe("fa");
  });
});
