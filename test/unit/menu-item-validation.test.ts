import { describe, expect, it } from "vitest";
import {
  assertIconChoice,
  hrefIsNavigable,
  resolveLinkHref,
  assertPlacement,
  isDescendant,
  itemLevel,
  MAX_MENU_DEPTH,
  subtreeHeight,
  type ItemNodeRef,
} from "../../src/services/menu/menu-item-validation.js";

// T12.3 — pure tree-integrity + shape guards for menu items.

// a → b → c  (a chain), plus a sibling d under a
const items: ItemNodeRef[] = [
  { id: "a", parentId: null },
  { id: "b", parentId: "a" },
  { id: "c", parentId: "b" },
  { id: "d", parentId: "a" },
];

describe("menu item validation (T12.3)", () => {
  it("computes 1-based item levels", () => {
    expect(itemLevel(items, "a")).toBe(1);
    expect(itemLevel(items, "b")).toBe(2);
    expect(itemLevel(items, "c")).toBe(3);
    expect(itemLevel(items, "d")).toBe(2);
  });

  it("computes subtree height (0 for a leaf)", () => {
    expect(subtreeHeight(items, "a")).toBe(2); // a→b→c
    expect(subtreeHeight(items, "b")).toBe(1);
    expect(subtreeHeight(items, "c")).toBe(0);
    expect(subtreeHeight(items, "d")).toBe(0);
  });

  it("detects descendants", () => {
    expect(isDescendant(items, "c", "a")).toBe(true);
    expect(isDescendant(items, "b", "a")).toBe(true);
    expect(isDescendant(items, "a", "c")).toBe(false);
    expect(isDescendant(items, "d", "b")).toBe(false);
  });

  it("enforces link shape per link type, and returns what to store (#939)", () => {
    // It returns rather than asserts: the validator removes what a browser
    // removes before deciding, so the value that was JUDGED is the value that
    // must be stored. A `void` guard here would have let the write keep the
    // raw input — a decision about one string and a row holding another.
    expect(resolveLinkHref("INTERNAL", "/about")).toBe("/about");
    expect(resolveLinkHref("EXTERNAL", "https://x.com")).toBe("https://x.com");
    expect(resolveLinkHref("NONE", null)).toBeNull();
    expect(resolveLinkHref("EXTERNAL", "ht\ttps://x.com/a")).toBe("https://x.com/a");

    expect(() => resolveLinkHref("INTERNAL", null)).toThrow();
    expect(() => resolveLinkHref("EXTERNAL", "   ")).toThrow();
    expect(() => resolveLinkHref("NONE", "/oops")).toThrow();
  });

  it("refuses an href that is not somewhere a browser can go (#939)", () => {
    // The shared validator's corpus is driven from the redirect and short-link
    // suites; these are the rows that matter HERE, where the destination is
    // rendered as an anchor on a public page.
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "//evil.example",
      "/\\evil.example",
    ]) {
      expect(() => resolveLinkHref("INTERNAL", bad), bad).toThrow();
      expect(() => resolveLinkHref("EXTERNAL", bad), bad).toThrow();
    }

    // And the type is a promise about the KIND, in both directions.
    expect(() => resolveLinkHref("INTERNAL", "https://elsewhere.example")).toThrow();
    expect(() => resolveLinkHref("EXTERNAL", "/relative")).toThrow();
  });

  it("reports whether a STORED href would be accepted today (#939)", () => {
    expect(hrefIsNavigable("INTERNAL", "/about")).toBe(true);
    expect(hrefIsNavigable("NONE", null)).toBe(true);
    expect(hrefIsNavigable("INTERNAL", "javascript:alert(1)")).toBe(false);
    expect(hrefIsNavigable("EXTERNAL", "/relative")).toBe(false);
    // A row that would be RENORMALISED is not navigable as stored: the string
    // in the column is not the one the validator approved.
    expect(hrefIsNavigable("EXTERNAL", "ht\ttps://x.com")).toBe(false);
  });

  it("rejects two icon sources at once", () => {
    expect(() => assertIconChoice("star", null)).not.toThrow();
    expect(() => assertIconChoice(null, "asset_1")).not.toThrow();
    expect(() => assertIconChoice(null, null)).not.toThrow();
    expect(() => assertIconChoice("star", "asset_1")).toThrow();
  });

  it("enforces placement: parent must be in-menu and depth bounded", () => {
    expect(() => assertPlacement(items, null, 0)).not.toThrow(); // root leaf
    expect(() => assertPlacement(items, "missing", 0)).toThrow(); // unknown parent
    // placing a leaf under c (level 3) would be level 4 → exceeds MAX_MENU_DEPTH
    expect(MAX_MENU_DEPTH).toBe(3);
    expect(() => assertPlacement(items, "c", 0)).toThrow();
    expect(() => assertPlacement(items, "b", 0)).not.toThrow(); // level 3, ok
    // moving a subtree of height 1 under b (level 2) → deepest at level 4 → throws
    expect(() => assertPlacement(items, "b", 1)).toThrow();
  });
});
