import { describe, expect, it } from "vitest";
import { STARTER_LAYOUT } from "../../src/services/dashboard/starter-layout.js";
import { getWidget } from "../../src/services/dashboard/widgets/registry.js";
import { composeFirstParty } from "../helpers/composition.js";

// The widgets are the modules' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

/**
 * The starter dashboard names widgets the registry has, at sizes they accept
 * (M71 T71.6). The layout is kept free of the registry so the kernel can write
 * it; this is what stops the two drifting apart.
 */
describe("the starter dashboard", () => {
  it("names only registered widgets, each at a size it offers, and none twice", () => {
    const problems = STARTER_LAYOUT.flatMap(({ widgetKey, size }) => {
      const widget = getWidget(widgetKey);
      if (!widget) return [`${widgetKey}: not in the registry`];
      return (widget.sizes as readonly string[]).includes(size)
        ? []
        : [`${widgetKey}: size ${size} is not one of ${widget.sizes.join(", ")}`];
    });
    expect(problems).toEqual([]);
    const keys = STARTER_LAYOUT.map((item) => item.widgetKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.length).toBeGreaterThan(0);
  });
});
