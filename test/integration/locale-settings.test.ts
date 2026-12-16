import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesOfSystemRole } from "../helpers/actors.js";

// No-op the Redis cache so the reader always resolves live from the DB and no
// state bleeds across cases (mirrors the feature-flags/nav-badge cache pattern).
vi.mock("../../src/lib/cache/locale-cache.js", () => ({
  getCachedLocaleConfig: vi.fn(async () => null),
  setCachedLocaleConfig: vi.fn(async () => {}),
  bustLocaleConfigCache: vi.fn(async () => {}),
  LOCALE_CONFIG_TTL_SECONDS: 60,
}));

const { prisma, resetDatabase } = await import("../helpers/db.js");
const {
  getEnabledLocales,
  getDefaultLocale,
  isEnabledLocale,
  I18N_ACTIVE_LOCALES_KEY,
  I18N_DEFAULT_LOCALE_KEY,
} = await import("../../src/services/i18n/locale-settings.js");
const { capabilityForGroup, canAccessGroup } =
  await import("../../src/services/settings/setting-groups.js");

/** M27 T27.1 — the locale-config reader (enabled set + default), invariant-safe. */
describe("locale-settings reader", () => {
  afterAll(async () => prisma.$disconnect());
  beforeEach(async () => resetDatabase());

  async function setActive(value: unknown) {
    await prisma.setting.create({
      data: {
        key: I18N_ACTIVE_LOCALES_KEY,
        group: "locales",
        label: "Active locales",
        type: "TEXT",
        value: value as never,
        isPublic: false,
      },
    });
  }
  async function setDefault(value: string) {
    await prisma.setting.create({
      data: {
        key: I18N_DEFAULT_LOCALE_KEY,
        group: "locales",
        label: "Default locale",
        type: "SELECT",
        value,
        isPublic: false,
      },
    });
  }

  it("reads the seeded-style config (en+fa enabled, en default)", async () => {
    await setActive(JSON.stringify(["en", "fa"]));
    await setDefault("en");
    expect(await getEnabledLocales()).toEqual(["en", "fa"]);
    expect(await getDefaultLocale()).toBe("en");
    expect(await isEnabledLocale("fa")).toBe(true);
    expect(await isEnabledLocale("de")).toBe(false);
  });

  it("uses the install default (en+fa) with no settings; a garbage value drops to the floor", async () => {
    // Absent setting → the seed baseline (both known locales), never empty.
    expect(await getEnabledLocales()).toEqual(["en", "fa"]);
    expect(await getDefaultLocale()).toBe("en");
  });

  it("degrades a malformed active-locales value to the safe floor", async () => {
    await setActive("not-json-at-all");
    expect(await getEnabledLocales()).toEqual(["en"]);
  });

  it("filters unknown codes and de-dupes; empty → floor", async () => {
    await setActive(JSON.stringify(["fa", "de", "fa", "xx", "en"]));
    expect(await getEnabledLocales()).toEqual(["fa", "en"]);
    await resetDatabase();
    await setActive(JSON.stringify(["zz", "qq"]));
    expect(await getEnabledLocales()).toEqual(["en"]);
  });

  it("coerces a default that is not in the enabled set to the first enabled", async () => {
    await setActive(JSON.stringify(["fa"]));
    await setDefault("en"); // en not enabled → coerce to fa
    expect(await getDefaultLocale()).toBe("fa");
  });

  it("the default is always a member of the enabled set", async () => {
    await setActive(JSON.stringify(["en", "fa"]));
    await setDefault("fa");
    const enabled = await getEnabledLocales();
    expect(enabled).toContain(await getDefaultLocale());
  });

  it("the `locales` settings group is developer-gated (locales:manage)", () => {
    expect(capabilityForGroup("locales")).toBe("locales:manage");
    expect(canAccessGroup(new Set(capabilitiesOfSystemRole("super_admin")), "locales")).toBe(false);
    expect(canAccessGroup(new Set(capabilitiesOfSystemRole("developer")), "locales")).toBe(true);
  });
});
