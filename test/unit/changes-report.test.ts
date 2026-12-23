import { describe, expect, it } from "vitest";
import {
  addedHeadings,
  operationsOf,
  renderReport,
  screenOf,
  touchedSections,
  type Report,
} from "../../scripts/changes/report.js";

/**
 * `npm run changes -- --since <ref>` tells a client what changed since it last
 * read, so the admin panel or a design review catches up from there instead of
 * reading every document again.
 */

const screens = [
  { id: "orders", title: "Orders", match: ["/admin/orders"] },
  { id: "order-drafts", title: "Draft orders", match: ["/admin/orders/drafts"] },
  { id: "storage", title: "Storage", match: ["/admin/storage"] },
];
const manifest = {
  "13-money": { title: "Payments", operations: ["POST /payments/return/{providerKey}"] },
};

function report(overrides: Partial<Report>): Report {
  return {
    since: "v1 (aaaaaaa)",
    to: "v2 (bbbbbbb)",
    added: [],
    removed: [],
    changed: new Map(),
    acrossTheApi: [],
    meaning: [],
    journeys: [],
    screenSections: [],
    otherPanelDocs: [],
    ...overrides,
  };
}

describe("the changes report", () => {
  it("files an /admin operation under the screen with the longest matching prefix", () => {
    expect(screenOf("/admin/orders/drafts/{id}", screens)?.id).toBe("order-drafts");
    expect(screenOf("/admin/orders/{id}", screens)?.id).toBe("orders");
    expect(screenOf("/admin/ordersx", screens)).toBeUndefined();
  });

  it("names every operation of a document as METHOD /path", () => {
    const ids = operationsOf({
      paths: { "/a": { get: {}, post: {}, parameters: [] }, "/b/{id}": { delete: {} } },
    });
    expect([...ids].sort()).toEqual(["DELETE /b/{id}", "GET /a", "POST /a"]);
  });

  it("reads the change notes a diff of the versioning document adds, and not the ones it keeps", () => {
    const diff = [
      " ### An old note",
      "+### Additive: storage locations, part 1 (#158)",
      "+| row |",
      "-### A removed note",
      "+### Payments: the re-check (#174)",
    ].join("\n");
    expect(addedHeadings(diff)).toEqual([
      "Additive: storage locations, part 1 (#158)",
      "Payments: the re-check (#174)",
    ]);
  });

  it("names the screen sections whose lines a diff touched, and only those", () => {
    const doc = [
      "# Screens", // 1
      "### `orders`", // 2
      "Orders text.", // 3
      "### `storage`", // 4
      "Storage text.", // 5
      "More storage.", // 6
      "### `tax`", // 7
      "Tax text.", // 8
    ].join("\n");
    const diff = "@@ -5 +5,2 @@\n-old\n+Storage text.\n+More storage.";
    expect(touchedSections(doc, diff)).toEqual(["`storage`"]);
  });

  it("groups operations by screen and journey, tells API-wide changes once, and lists what to read again", () => {
    const text = renderReport(
      report({
        added: ["GET /admin/storage/status", "POST /payments/return/{providerKey}", "GET /new"],
        removed: ["DELETE /admin/orders/{id}"],
        changed: new Map([
          [
            "PATCH /admin/orders/drafts/{id}",
            [
              {
                rule: "x",
                severity: "info",
                path: "/admin/orders/drafts/{id}",
                operation: "PATCH",
                detail: "accepts a new optional parameter `header:Idempotency-Key`",
              },
            ],
          ],
        ]),
        acrossTheApi: [{ detail: "documents a new 429 response", count: 851 }],
        meaning: ["Payments: the re-check (#174)"],
        journeys: ["A docs/journeys/07-site/storage.md", "M docs/journeys/13-money/gateways.md"],
        screenSections: ["`storage`"],
      }),
      screens,
      manifest,
    );
    expect(text).toContain("# What changed since v1 (aaaaaaa)");
    expect(text).toContain(
      "### Screen `storage` — Storage\n\n- **added** `GET /admin/storage/status`",
    );
    expect(text).toContain(
      "### Screen `orders` — Orders\n\n- **removed** `DELETE /admin/orders/{id}`",
    );
    expect(text).toContain(
      "### Screen `order-drafts` — Draft orders\n\n- **changed** `PATCH /admin/orders/drafts/{id}`\n" +
        "  - info: accepts a new optional parameter `header:Idempotency-Key`",
    );
    expect(text).toContain(
      "### Journeys 13-money — Payments\n\n- **added** `POST /payments/return/{providerKey}`",
    );
    expect(text).toContain("### Journeys (not in the manifest yet)\n\n- **added** `GET /new`");
    expect(text).toContain("- documents a new 429 response (851 operations)");
    expect(text).toContain(
      "- [Payments: the re-check (#174)](../docs/api-versioning.md#payments-the-re-check-174)",
    );
    expect(text).toContain("- [`storage`](../docs/admin-panel/screens.md#storage)");
    expect(text).toContain("- new: `docs/journeys/07-site/storage.md`");
    expect(text).toContain("- changed: `docs/journeys/13-money/gateways.md`");
  });
});
