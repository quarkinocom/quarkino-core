import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * F-227: the translated name of a place is served.
 *
 * `PUT /admin/divisions/{id}/translations/{locale}` stored a place's name in
 * another language and no read ever used it: the provinces of an address form
 * came back in the base language whoever asked. The rows here are the test's own.
 */
const { buildApp } = await import("../../../src/app.js");
const { prisma, resetDatabase } = await import("../../helpers/db.js");
const { bustLocaleConfig } = await import("../../../src/services/i18n/locale-settings.js");
const { loadEntityTranslations } = await import("../../../src/services/i18n/translation-store.js");

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
  await app.ready();
});
afterAll(async () => app.close());

beforeEach(async () => {
  await resetDatabase();
  await prisma.setting.create({
    data: {
      key: "i18n_active_locales",
      group: "locales",
      label: "Active locales",
      type: "TEXT",
      value: JSON.stringify(["en", "fa"]),
    },
  });
  await bustLocaleConfig();
  await prisma.country.create({ data: { code: "IR", name: "Iran", isEu: false } });
  const country = await prisma.division.create({
    data: { name: "Iran", level: "COUNTRY", countryCode: "IR", path: "/", depth: 0 },
  });
  const tehran = await prisma.division.create({
    data: {
      name: "Tehran",
      level: "PROVINCE",
      parentId: country.id,
      path: `/${country.id}/`,
      depth: 1,
      isoCode: "IR-23",
    },
  });
  await prisma.division.create({
    data: {
      name: "Fars",
      level: "PROVINCE",
      parentId: country.id,
      path: `/${country.id}/`,
      depth: 1,
      isoCode: "IR-07",
    },
  });
  await prisma.translation.create({
    data: {
      entityType: "division",
      entityId: tehran.id,
      field: "name",
      locale: "fa",
      value: "تهران",
    },
  });
  await loadEntityTranslations("division", [tehran.id]);
});

const provinces = async (locale?: string) => {
  const res = await app.inject({
    method: "GET",
    url: `/reference/countries/IR/provinces${locale ? `?locale=${locale}` : ""}`,
  });
  expect(res.statusCode).toBe(200);
  return res;
};

describe("GET /reference/countries/{code}/provinces — F-227: the name in the request's locale", () => {
  it("🔴 F-227: answers the Persian name when the locale is fa, and the base name for a place without one", async () => {
    const res = await provinces("fa");
    const byCode = Object.fromEntries(
      res.json().provinces.map((p: { code: string; name: string }) => [p.code, p.name]),
    );
    expect(byCode["IR-23"]).toBe("تهران");
    // Fars has no Persian name: the base name stands, never a blank.
    expect(byCode["IR-07"]).toBe("Fars");
  });

  it("answers the base name for the default locale, and keeps the order and the codes", async () => {
    const res = await provinces("en");
    expect(
      res
        .json()
        .provinces.map((p: { code: string; name: string }) => ({ code: p.code, name: p.name })),
    ).toEqual([
      { code: "IR-07", name: "Fars" },
      { code: "IR-23", name: "Tehran" },
    ]);
    // Each carries its place id, the `divisionId` an address stores and the
    // parent its cities are listed under.
    for (const p of res.json().provinces) expect(p.id).toEqual(expect.any(String));
  });

  it("tells a cache the answer varies by language", async () => {
    const res = await provinces("fa");
    expect(String(res.headers.vary ?? "").toLowerCase()).toContain("accept-language");
  });
});
