import { beforeEach, describe, expect, it } from "vitest";
import type { SettingType } from "../../src/generated/prisma/enums.js";

/**
 * The email brand is read from the instance's settings (#1275) — the same
 * `branding` keys `GET /config` hands the storefront — and the logo is linked
 * only when a mail client can show it and the public media proxy will serve it.
 */
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { getEmailBrand } = await import("../../src/services/notifications/email-brand.js");
const { NEUTRAL_SITE_NAME } = await import("../../src/services/settings/site-identity.js");

const BASE = "https://api.example.test";

const setting = (key: string, group: string, type: SettingType, value: unknown) =>
  prisma.setting.create({ data: { key, group, label: key, type, value: value as never } });

let sequence = 0;
function asset(overrides: Record<string, unknown> = {}) {
  sequence += 1;
  return prisma.asset.create({
    data: {
      kind: "IMAGE",
      storageKey: `media/logo-${sequence}.png`,
      mimeType: "image/png",
      sizeBytes: 10,
      originalName: "logo.png",
      checksum: `logo-sum-${sequence}`,
      ...overrides,
    } as never,
  });
}

beforeEach(async () => {
  await resetDatabase();
});

describe("getEmailBrand (#1275)", () => {
  it("reads the name, the logo's public URL, the colour and the font from settings", async () => {
    const logo = await asset();
    await Promise.all([
      setting("site_title", "general", "TEXT", "Example Works"),
      setting("logo", "branding", "IMAGE", logo.id),
      setting("primary_color", "branding", "TEXT", "#0f766e"),
      setting("font_family", "branding", "TEXT", "Inter"),
    ]);

    expect(await getEmailBrand(BASE)).toEqual({
      name: "Example Works",
      // The ORIGINAL upload: every variant is WebP, which Outlook does not show.
      logoUrl: `${BASE}/media/${logo.id}`,
      accentColor: "#0f766e",
      fontFamily: "Inter",
    });
  });

  it.each(["image/jpeg", "image/gif"])("links a %s logo, as it does a PNG", async (mimeType) => {
    const logo = await asset({ mimeType });
    await setting("logo", "branding", "IMAGE", logo.id);
    expect((await getEmailBrand(BASE)).logoUrl).toBe(`${BASE}/media/${logo.id}`);
  });

  it("is the neutral brand on an instance that has set nothing", async () => {
    expect(await getEmailBrand(BASE)).toEqual({
      name: NEUTRAL_SITE_NAME,
      logoUrl: null,
      accentColor: null,
      fontFamily: null,
    });
  });

  it.each([
    ["an SVG, which Gmail strips", { kind: "SVG", mimeType: "image/svg+xml" }],
    ["a WebP, which Outlook for Windows does not render", { mimeType: "image/webp" }],
    ["a private asset, which the public proxy refuses", { isPrivate: true }],
    ["an asset whose scan found malware", { scanStatus: "INFECTED" }],
    ["an asset that is not an image", { kind: "VIDEO" }],
  ])("links no logo for %s", async (_label, overrides) => {
    const logo = await asset(overrides);
    await setting("logo", "branding", "IMAGE", logo.id);
    expect((await getEmailBrand(BASE)).logoUrl).toBeNull();
  });

  it("links no logo when the setting names an asset that does not exist", async () => {
    await setting("logo", "branding", "IMAGE", "00000000-0000-4000-8000-000000000000");
    expect((await getEmailBrand(BASE)).logoUrl).toBeNull();
  });

  it("links no logo without an absolute public base URL — a relative src is useless in mail", async () => {
    const logo = await asset();
    await setting("logo", "branding", "IMAGE", logo.id);
    expect((await getEmailBrand("")).logoUrl).toBeNull();
    expect((await getEmailBrand("/api")).logoUrl).toBeNull();
  });
});
