import { describe, expect, it } from "vitest";
import { applyNavPrefs } from "../../src/services/admin-nav/apply-prefs.js";
import type { NavGroup } from "../../src/services/admin-nav/types.js";

// T21.2 — the pure preference layer (hide / reorder / pin), fail-closed.

function tree(): NavGroup[] {
  return [
    {
      key: "content",
      label: "Content",
      icon: "file",
      items: [
        {
          key: "content.entries",
          label: "Entries",
          icon: "file",
          path: "/e",
          creatable: true,
          readOnly: false,
          keywords: [],
        },
        {
          key: "content.media",
          label: "Media",
          icon: "img",
          path: "/m",
          creatable: false,
          readOnly: false,
          keywords: [],
        },
      ],
    },
    {
      key: "commerce",
      label: "Commerce",
      icon: "bag",
      items: [
        {
          key: "commerce.orders",
          label: "Orders",
          icon: "receipt",
          path: "/o",
          creatable: false,
          readOnly: false,
          keywords: [],
          badge: 3,
        },
      ],
    },
  ];
}

describe("applyNavPrefs (T21.2)", () => {
  it("null pref → tree unchanged", () => {
    expect(applyNavPrefs(tree(), null)).toEqual(tree());
  });

  it("hides an item and drops a group left empty", () => {
    const out = applyNavPrefs(tree(), { pinned: [], hidden: ["commerce.orders"], order: {} });
    expect(out.map((g) => g.key)).toEqual(["content"]);
  });

  it("reorders items within a group; unnamed items keep their tail order", () => {
    const out = applyNavPrefs(tree(), {
      pinned: [],
      hidden: [],
      order: { content: ["content.media", "content.entries"] },
    });
    const content = out.find((g) => g.key === "content")!;
    expect(content.items.map((i) => i.key)).toEqual(["content.media", "content.entries"]);
  });

  it("hoists pinned items into a leading 'pinned' group, removing them from home", () => {
    const out = applyNavPrefs(tree(), {
      pinned: ["commerce.orders", "content.entries"],
      hidden: [],
      order: {},
    });
    expect(out[0]!.key).toBe("pinned");
    expect(out[0]!.items.map((i) => i.key)).toEqual(["commerce.orders", "content.entries"]);
    // pinned items keep their data (e.g. the orders badge) and leave their home group
    expect(out[0]!.items.find((i) => i.key === "commerce.orders")!.badge).toBe(3);
    expect(out.find((g) => g.key === "commerce")).toBeUndefined(); // emptied → dropped
    const content = out.find((g) => g.key === "content")!;
    expect(content.items.map((i) => i.key)).toEqual(["content.media"]);
  });

  it("fail-closed: a pinned/hidden key absent from the (filtered) tree is ignored", () => {
    // "people.users" isn't in this filtered tree (admin can't reach it) — pinning
    // or hiding it must have no effect and never introduce it.
    const out = applyNavPrefs(tree(), {
      pinned: ["people.users"],
      hidden: ["people.users"],
      order: { people: ["people.users"] },
    });
    expect(out.flatMap((g) => g.items.map((i) => i.key))).not.toContain("people.users");
    expect(out.some((g) => g.key === "pinned")).toBe(false);
    expect(out.map((g) => g.key)).toEqual(["content", "commerce"]);
  });
});
