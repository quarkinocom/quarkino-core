import { afterEach, describe, expect, it } from "vitest";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { FIRST_PARTY_UNITS } from "../../src/modules/first-party-units.js";
import { selectModules } from "../../src/modules/selection.js";
import { assertDecoratorCallsInner } from "../../src/services/decoration/contract.js";
import { decorated } from "../../src/services/decoration/registry.js";
import { sitemapFollowsTheAddress } from "../../src/services/seo/sitemap/address.js";
import {
  resetSitemapRebuildStateForTests,
  sitemapRegenerationPending,
} from "../../src/services/seo/sitemap/shards.js";
import {
  SETTING_INVALIDATE,
  type InvalidateSetting,
  type SettingChange,
} from "../../src/services/settings/setting-invalidation.js";
import { STOREFRONT_URL_KEY } from "../../src/services/settings/storefront-url.js";

/**
 * What a changed setting makes stale (M76 T76.2, #1319): the kernel's call, and
 * the one decorator a first-party module puts on it.
 *
 * The settings service asked content's sitemap for a rebuild when the
 * storefront address changed (#1146). The kernel now declares the call that
 * settles a setting write and names nothing but its own page index; content
 * wraps it. `test/integration/sitemap.test.ts` holds the round trip through
 * the settings write; this file holds the decorator to its contract, and the
 * call to who wraps it.
 */

afterEach(() => resetSitemapRebuildStateForTests());

const compose = (...modules: [string, ...string[]]) => composeUnits(selectModules(modules).units);

/** The decorator around a stand-in for the kernel's busts, which records its calls. */
function wrapped(): { call: InvalidateSetting; inner: SettingChange[] } {
  const inner: SettingChange[] = [];
  const call = sitemapFollowsTheAddress.decorate(async (change) => {
    inner.push(change);
  });
  return { call, inner };
}

describe("content's sitemap decorator (#1146, #1319)", () => {
  it("calls the kernel's busts it wraps (T76.6 AC3)", async () => {
    await expect(
      assertDecoratorCallsInner(sitemapFollowsTheAddress, {
        args: [{ key: STOREFRONT_URL_KEY, level: "instance" }],
        returns: undefined,
      }),
    ).resolves.toBeUndefined();
  });

  it("asks for a rebuild when the instance's storefront address changes, after the busts", async () => {
    const { call, inner } = wrapped();
    expect(sitemapRegenerationPending()).toBe(false);
    await call({ key: STOREFRONT_URL_KEY, level: "instance" });
    expect(inner).toEqual([{ key: STOREFRONT_URL_KEY, level: "instance" }]);
    expect(sitemapRegenerationPending()).toBe(true);
  });

  it("asks for nothing on another key", async () => {
    const { call, inner } = wrapped();
    await call({ key: "seo_default_title", level: "instance" });
    expect(inner).toHaveLength(1);
    expect(sitemapRegenerationPending()).toBe(false);
  });

  it("asks on an organisation's own address: its pages leave the instance's sitemap (#356)", async () => {
    const { call } = wrapped();
    await call({ key: STOREFRONT_URL_KEY, level: "organization" });
    expect(sitemapRegenerationPending()).toBe(true);
  });
});

describe("the kernel's call, and who wraps it", () => {
  const busts = async () => {};

  it("is catalogued under the id a module names", () => {
    expect(SETTING_INVALIDATE.id).toBe("kernel.settings.invalidate");
  });

  it("is the kernel's own where content is not composed", () => {
    // The kernel alone: every module depends on content, so no selection is.
    const kernelOnly = composeUnits(FIRST_PARTY_UNITS.filter((unit) => unit.id === "kernel"));
    runInComposition(kernelOnly, () => {
      expect(decorated(SETTING_INVALIDATE, busts)).toBe(busts);
    });
  });

  it("is wrapped by content where content is, and the wrapper asks for the rebuild", async () => {
    const composition = compose("content");
    const owners = composition
      .slot<{ key: string; target: string }>("decorators")
      .owned.filter(({ entry }) => entry.target === SETTING_INVALIDATE.id)
      .map(({ owner, entry }) => `${owner}:${entry.key}`);
    expect(owners).toEqual(["content:content.sitemap-address", "content:content.term-addresses"]);
    await runInComposition(composition, async () => {
      const call = decorated(SETTING_INVALIDATE, busts);
      expect(call).not.toBe(busts);
      await call({ key: STOREFRONT_URL_KEY, level: "instance" });
    });
    expect(sitemapRegenerationPending()).toBe(true);
  });
});
