import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDatabase } from "../helpers/db.js";
import {
  asOrigin,
  getStorefrontUrl,
  STOREFRONT_URL_KEY,
} from "../../src/services/settings/storefront-url.js";
import { organizationById } from "../../src/services/settings/setting-resolution.js";
import { isOverridable } from "../../src/services/settings/setting-overrides.js";

/**
 * The storefront address is configuration, not deployment (#712).
 *
 * The property that makes this worth a test rather than a refactor: an operator
 * changes the value and the very next request uses it. Before this it was
 * `PUBLIC_WEB_URL`, read from `fastify.config` by twenty call sites, so the
 * answer to "what is our address" was fixed at the moment the process started.
 *
 * ## The fallback is asserted as deliberately as the value
 *
 * An instance that never sets the row must behave EXACTLY as it did, or this is
 * a breaking change dressed as a refactor. So the environment variable is still
 * the answer when the row is missing, and a malformed row does not take the
 * links down — it falls back rather than propagating a value that would build
 * `undefined/sitemap.xml`.
 */
describe("the storefront address (#712)", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  const seed = (value: unknown) =>
    prisma.setting.create({
      data: {
        key: STOREFRONT_URL_KEY,
        group: "seo",
        label: "Public storefront address",
        type: "URL",
        value: value as never,
        isPublic: false,
      },
    });

  it("reads the setting, and a change is visible to the NEXT call", async () => {
    await seed("https://acme.test");
    expect(await getStorefrontUrl()).toBe("https://acme.test");

    await prisma.setting.update({
      where: { key: STOREFRONT_URL_KEY },
      data: { value: "https://moved.test" },
    });
    // No restart, no redeploy — the point of the issue.
    expect(await getStorefrontUrl()).toBe("https://moved.test");
  });

  it("falls back to the environment when the row is absent", async () => {
    // The compatibility promise: an instance that never sets it is unchanged.
    const previous = process.env.PUBLIC_WEB_URL;
    process.env.PUBLIC_WEB_URL = "https://from-env.test";
    try {
      expect(await getStorefrontUrl()).toBe("https://from-env.test");
    } finally {
      if (previous === undefined) delete process.env.PUBLIC_WEB_URL;
      else process.env.PUBLIC_WEB_URL = previous;
    }
  });

  it("falls back rather than serving a malformed value", async () => {
    // A typo in the panel must not produce links; it must produce the old
    // behaviour. `""` is the dangerous one: it is falsy, it is a string, and a
    // URL built on it looks relative and works locally.
    const previous = process.env.PUBLIC_WEB_URL;
    process.env.PUBLIC_WEB_URL = "https://from-env.test";
    try {
      for (const bad of ["", "   ", "example.com", "ftp://x.test", "not a url"]) {
        await prisma.setting.deleteMany({ where: { key: STOREFRONT_URL_KEY } });
        await seed(bad);
        expect(await getStorefrontUrl(), `accepted ${JSON.stringify(bad)}`).toBe(
          "https://from-env.test",
        );
      }
    } finally {
      if (previous === undefined) delete process.env.PUBLIC_WEB_URL;
      else process.env.PUBLIC_WEB_URL = previous;
    }
  });

  it("refuses a trailing path, because `new URL` would silently drop it", async () => {
    // `new URL("/sitemap.xml", "https://x.test/shop")` is `https://x.test/sitemap.xml`.
    // The operator's `/shop` vanishes with no error anywhere, which is why the
    // value is an ORIGIN and the refusal happens at the value rather than at
    // each of the twenty places that build a link from it.
    expect(asOrigin("https://x.test/shop")).toBeNull();
    expect(asOrigin("https://x.test/?utm=1")).toBeNull();
    expect(asOrigin("https://x.test#top")).toBeNull();
    // These are the same origin and both are fine.
    expect(asOrigin("https://x.test")).toBe("https://x.test");
    expect(asOrigin("https://x.test/")).toBe("https://x.test");
    expect(asOrigin("  https://x.test:8443/  ")).toBe("https://x.test:8443");
  });

  it("is an organisation's own when it sets one, and the instance's when it does not", async () => {
    // Denied until #1106, because no public request could say which shop it was
    // for. The switch was one line in `setting-overrides.ts`; this reader did
    // not change.
    expect(isOverridable(STOREFRONT_URL_KEY, "seo")).toBe(true);

    const theirs = await prisma.organization.create({ data: { key: "o1", name: "O" } });
    const silent = await prisma.organization.create({ data: { key: "o2", name: "P" } });
    await seed("https://instance.test");
    await prisma.organizationSetting.create({
      data: { organizationId: theirs.id, key: STOREFRONT_URL_KEY, value: "https://theirs.test" },
    });

    expect(await getStorefrontUrl(organizationById(theirs.id))).toBe("https://theirs.test");
    // An organisation that set nothing inherits the instance's — every caller's
    // answer before.
    expect(await getStorefrontUrl(organizationById(silent.id))).toBe("https://instance.test");
    expect(await getStorefrontUrl()).toBe("https://instance.test");
  });
});
