import { describe, expect, it } from "vitest";
import { isOverridable } from "../../src/services/settings/setting-overrides.js";
import { LEGACY_SETTING_KEYS } from "../../src/services/commerce/sale-rules/legacy-settings.js";
import { shippedSettings } from "../helpers/shipped-settings.js";

const SHIPPED = await shippedSettings();

/**
 * The premise `resolve.ts` rests on, asserted rather than assumed (#731 AC 3).
 *
 * `resolveSaleRules` resolves its legacy settings with NO organisation, and the
 * comment there explains why that is a decision rather than an omission: the
 * keys in the chain are instance-only, so an overlay would have nothing to say.
 * A comment cannot notice the day that stops being true.
 *
 * The consequence if it does stop being true is not a wrong value on one page.
 * `resolveSaleRules` is CACHED by content type, so an overridable key in this
 * chain would be resolved once and served to every tenant — one organisation's
 * reserve window applied to another's checkout, deterministically, until the
 * cache was busted. That is why the fix this test demands has two halves, and
 * why it names both.
 */
describe("the sale-rules chain resolves nothing a tenant can override (#731)", () => {
  const groups = new Map(SHIPPED.map((row) => [row.key, row.group]));
  const groupOf = (key: string) => groups.get(key);

  it("finds the keys and their groups — the corpus is real", () => {
    // Without this the loop below could iterate nothing and pass.
    const keys = Object.values(LEGACY_SETTING_KEYS);
    expect(keys.length).toBeGreaterThanOrEqual(6);
    for (const key of keys) {
      expect(groupOf(key), `${key} is not seeded, so its group cannot be read`).toBeDefined();
    }
  });

  it("🔴 every key in the chain is instance-only", () => {
    const overridable = Object.values(LEGACY_SETTING_KEYS).filter((key) =>
      isOverridable(key, groupOf(key)!),
    );

    expect(
      overridable,
      "these keys are now tenant-overridable, and `resolveSaleRules` resolves them with no " +
        "organisation AND caches the result per content type — so one tenant's value would be " +
        "served to every other. Thread the acting organisation into `resolveSaleRules` and into " +
        "its CACHE KEY together; doing either alone is worse than doing neither:\n  " +
        overridable.join("\n  "),
    ).toEqual([]);
  });

  it("the check can fail — `isOverridable` says yes to something", () => {
    // A guard built on a predicate that answers `false` to everything would pass
    // for any list. `site_title` is the control: branding is overridable by
    // design, which is the whole reason the overlay exists.
    expect(isOverridable("site_title", "general")).toBe(true);
  });
});
