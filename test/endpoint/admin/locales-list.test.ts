import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { asAdmin, asAdminWithout, asOperatorIn } from "../../helpers/actors.js";
import { expectError } from "../../helpers/contract.js";

/**
 * `GET /admin/i18n/locales` (D-012 D): every language this build knows, with
 * where it comes from, whether it is enabled or the default, and how much of
 * the system's messages it translates.
 *
 * The app is built with the worked-example directory (`test/fixtures/locales`,
 * German, partly translated), so the list carries a language from the
 * operator's directory as well as the kernel's two.
 */

vi.mock("../../../src/lib/queue/queues.js", () => ({
  transactionalEmailQueue: { add: vi.fn() },
}));

const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");

const URL = "/admin/i18n/locales";
const FIXTURE = join(import.meta.dirname, "../../fixtures/locales");

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildApp({ localesDir: FIXTURE });
  await app.ready();
});
afterAll(async () => app.close());
beforeEach(async () => {
  await resetDatabase();
  await bustLocaleConfig();
});

const get = (cookie?: string, headers: Record<string, string> = {}) =>
  app.inject({ method: "GET", url: URL, headers: { ...(cookie ? { cookie } : {}), ...headers } });

interface Listed {
  enabled: string[];
  default: string;
  fallback: string;
  locales: {
    code: string;
    source: string;
    direction: string;
    enabled: boolean;
    default: boolean;
    catalogueCoverage: {
      keys: number;
      translated: number;
      units: { unit: string; keys: number }[];
    };
  }[];
}

describe("GET /admin/i18n/locales — the languages of the instance", () => {
  it("S1 200 — with nothing stored, en and fa are enabled and en is the default", async () => {
    const developer = await asAdmin(app, ["locales:manage"]);
    const res = await get(developer.cookie);
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    const body = res.json<Listed>();
    expect(body).toMatchObject({ enabled: ["en", "fa"], default: "en", fallback: "en" });
    const codes = body.locales.map((locale) => locale.code);
    expect(codes.slice(0, 2)).toEqual(["en", "fa"]);
    expect(codes).toContain("de");
    const fa = body.locales.find((locale) => locale.code === "fa")!;
    expect(fa).toMatchObject({ source: "kernel", direction: "rtl", enabled: true, default: false });
  });

  it("S2 200 — the stored set and default are read; a directory language says so", async () => {
    await prisma.setting.create({
      data: {
        key: "i18n_active_locales",
        group: "locales",
        label: "Active",
        type: "TEXT",
        value: JSON.stringify(["fa", "de"]),
      },
    });
    await prisma.setting.create({
      data: {
        key: "i18n_default_locale",
        group: "locales",
        label: "Default",
        type: "SELECT",
        value: "fa",
      },
    });
    const developer = await asAdmin(app, ["locales:manage"]);
    const body = (await get(developer.cookie)).json<Listed>();
    expect(body).toMatchObject({ enabled: ["fa", "de"], default: "fa" });
    const de = body.locales.find((locale) => locale.code === "de")!;
    expect(de).toMatchObject({ source: "directory", enabled: true, default: false });
    const en = body.locales.find((locale) => locale.code === "en")!;
    expect(en).toMatchObject({ enabled: false, default: false });
  });

  it("🔴 S3 — catalogue coverage: en and fa are complete, the partial German is not", async () => {
    // The cost of the en fallback for a Persian shop is a gap shown in
    // English, so fa must answer complete here as the parity test holds it.
    const developer = await asAdmin(app, ["locales:manage"]);
    const body = (await get(developer.cookie)).json<Listed>();
    const coverage = (code: string) =>
      body.locales.find((locale) => locale.code === code)!.catalogueCoverage;
    const en = coverage("en");
    expect(en.keys).toBeGreaterThan(1000);
    expect(en.translated).toBe(en.keys);
    expect(coverage("fa")).toMatchObject({ keys: en.keys, translated: en.keys });
    const de = coverage("de");
    expect(de.keys).toBe(en.keys);
    expect(de.translated).toBeGreaterThan(0);
    expect(de.translated).toBeLessThan(de.keys);
    expect(en.units.map((unit) => unit.unit)).toContain("kernel");
    expect(en.units.reduce((sum, unit) => sum + unit.keys, 0)).toBe(en.keys);
  });

  it("S4 401 — no session, and a garbage one", async () => {
    expect((await get()).statusCode).toBe(401);
    expect((await get("session=garbage")).statusCode).toBe(401);
  });

  it("🔒 S5 403 — a super-admin without locales:manage", async () => {
    const operator = await asAdminWithout(app, "locales:manage");
    expectError(await get(operator.cookie), 403, "FORBIDDEN");
  });

  it("🔒 S6 403 — a company's operator who holds locales:manage there", async () => {
    const company = await prisma.organization.create({ data: { key: "tenant", name: "Tenant" } });
    const operator = await asOperatorIn(app, company, ["locales:manage"]);
    const res = await get(operator.cookie, operator.headers);
    expect(expectError(res, 403, "FORBIDDEN").key).toBe("locale.instance_only");
  });
});
