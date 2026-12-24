import { describe, expect, it } from "vitest";
import {
  measure,
  ownership,
  rootReach,
  runtimeCycles,
  type Graph,
} from "../../scripts/deps/measure.js";

/**
 * What `deps:check` measures, over graphs of a few files (M76 T76.1). The real
 * tree is the gate step's; the tool's own graph is `deps-cruise.test.ts`.
 */

const value = (to: string) => ({ to, typeOnly: false });
const type = (to: string) => ({ to, typeOnly: true });
const graphOf = (edges: Record<string, ReturnType<typeof value>[]>): Graph =>
  new Map(Object.entries(edges));

describe("ownership", () => {
  it("gives a module its folder, and its domains in every layer", () => {
    const owner = ownership(
      graphOf({
        "src/modules/commerce/module.ts": [],
        "src/services/order/order.service.ts": [],
        "src/routes/order/order.routes.ts": [],
        "src/services/settings/settings.service.ts": [],
        "src/modules/kernel/module.ts": [],
      }),
    );
    expect(Object.fromEntries(owner)).toEqual({
      "src/modules/commerce/module.ts": "commerce",
      "src/services/order/order.service.ts": "commerce",
      "src/routes/order/order.routes.ts": "commerce",
      "src/services/settings/settings.service.ts": "kernel",
      "src/modules/kernel/module.ts": "kernel",
    });
  });

  it("gives a module the file only its manifest imports, and leaves one the kernel's manifest shares", () => {
    const owner = ownership(
      graphOf({
        "src/modules/commerce/module.ts": [
          value("src/services/admin-bulk/coupons.bulk.ts"),
          value("src/services/settings/reference-data.ts"),
        ],
        "src/modules/kernel/module.ts": [value("src/services/settings/reference-data.ts")],
        "src/services/admin-bulk/coupons.bulk.ts": [],
        "src/services/settings/reference-data.ts": [],
      }),
    );
    expect(owner.get("src/services/admin-bulk/coupons.bulk.ts")).toBe("commerce");
    expect(owner.get("src/services/settings/reference-data.ts")).toBe("kernel");
  });

  it("gives a mixed folder's file the one owner of what imports it, and the kernel when there are two", () => {
    const owner = ownership(
      graphOf({
        "src/modules/commerce/module.ts": [value("src/routes/admin/orders.routes.ts")],
        "src/modules/content/module.ts": [value("src/routes/admin/menus.routes.ts")],
        "src/routes/admin/orders.routes.ts": [
          value("src/controllers/admin/order-desk.controller.ts"),
          value("src/models/admin/shared.schemas.ts"),
        ],
        "src/routes/admin/menus.routes.ts": [value("src/models/admin/shared.schemas.ts")],
        "src/controllers/admin/order-desk.controller.ts": [],
        "src/models/admin/shared.schemas.ts": [],
      }),
    );
    expect(owner.get("src/routes/admin/orders.routes.ts")).toBe("commerce");
    expect(owner.get("src/controllers/admin/order-desk.controller.ts")).toBe("commerce");
    expect(owner.get("src/models/admin/shared.schemas.ts")).toBe("kernel");
  });

  it("counts a kernel importer outside the mixed folders, so a file the kernel shares with one module stays the kernel's", () => {
    // `repositories/admin/saved-view.repository.ts`: imported by commerce's
    // coupon rulebook and by the kernel's export filters. The kernel's files
    // have no owner until the last step, so the propagation once saw only
    // commerce, filed the repository there, and counted the kernel's own
    // import of it as a kernel → module edge.
    const owner = ownership(
      graphOf({
        "src/services/coupon/rulebook-admin.service.ts": [
          value("src/repositories/admin/saved-view.repository.ts"),
        ],
        "src/services/export/filters.ts": [
          value("src/repositories/admin/saved-view.repository.ts"),
        ],
        "src/repositories/admin/saved-view.repository.ts": [],
      }),
    );
    expect(owner.get("src/repositories/admin/saved-view.repository.ts")).toBe("kernel");
  });
});

describe("the runtime cycles (AC3)", () => {
  it("finds a cycle of value imports, with every file in it", () => {
    expect(
      runtimeCycles(
        graphOf({
          "src/a.ts": [value("src/b.ts")],
          "src/b.ts": [value("src/c.ts")],
          "src/c.ts": [value("src/a.ts")],
        }),
      ),
    ).toEqual([["src/a.ts", "src/b.ts", "src/c.ts"]]);
  });

  it("finds none when a type-only import closes it", () => {
    expect(
      runtimeCycles(
        graphOf({
          "src/a.ts": [value("src/b.ts")],
          "src/b.ts": [value("src/c.ts")],
          "src/c.ts": [type("src/a.ts")],
        }),
      ),
    ).toEqual([]);
  });

  it("orders cycles largest first, and ignores an edge that leaves the graph", () => {
    const cycles = runtimeCycles(
      graphOf({
        "src/x.ts": [value("src/y.ts"), value("node_modules/z/index.js")],
        "src/y.ts": [value("src/x.ts")],
        "src/p.ts": [value("src/q.ts")],
        "src/q.ts": [value("src/r.ts")],
        "src/r.ts": [value("src/p.ts")],
      }),
    );
    expect(cycles.map((cycle) => cycle.length)).toEqual([3, 2]);
  });
});

describe("the boundary edges", () => {
  const graph = graphOf({
    "src/modules/index.ts": [value("src/modules/commerce/module.ts")],
    "src/modules/commerce/module.ts": [],
    "src/services/settings/commerce-settings.ts": [
      value("src/services/commerce/sale-rules/resolve.ts"),
    ],
    "src/services/i18n/translatable-entry.ts": [type("src/models/content/field.types.ts")],
    "src/services/commerce/sale-rules/resolve.ts": [
      value("src/services/content/entry-read.service.ts"),
      value("src/modules/content/public/entries.ts"),
      value("src/services/settings/commerce-settings.ts"),
    ],
    "src/services/content/entry-read.service.ts": [],
    "src/modules/content/public/entries.ts": [],
    "src/models/content/field.types.ts": [],
  });

  it("names every kernel → module import, value or type, and not the composition root's (AC2)", () => {
    expect(measure(graph).kernelToModule).toEqual([
      "src/services/i18n/translatable-entry.ts -> src/models/content/field.types.ts",
      "src/services/settings/commerce-settings.ts -> src/services/commerce/sale-rules/resolve.ts",
    ]);
  });

  it("names a module reaching another's internals, and not its public entry, nor the kernel", () => {
    expect(measure(graph).moduleInternals).toEqual([
      "src/services/commerce/sale-rules/resolve.ts -> src/services/content/entry-read.service.ts",
    ]);
  });
});

describe("a project's files (D80.6)", () => {
  const graph = graphOf({
    "src/projects/acme/lookups/lookup.service.ts": [
      value("src/modules/wallet/public/index.ts"),
      value("src/services/wallet/wallet.service.ts"),
      value("src/services/settings/settings.service.ts"),
    ],
    "src/modules/wallet/public/index.ts": [],
    "src/services/wallet/wallet.service.ts": [],
    "src/services/settings/settings.service.ts": [],
  });

  it("are a module's, not the kernel's: a module's public entry is theirs to import", () => {
    expect(measure(graph).kernelToModule).toEqual([]);
  });

  it("🔴 are held to a module's rule: reaching past a public entry is named", () => {
    expect(measure(graph).moduleInternals).toEqual([
      "src/projects/acme/lookups/lookup.service.ts -> src/services/wallet/wallet.service.ts",
    ]);
  });
});

describe("the direction between modules (#1392)", () => {
  const PUBLIC = (id: string) => `src/modules/${id}/public/index.ts`;
  const graph = graphOf({
    "src/services/payments/payment-method.service.ts": [
      value(PUBLIC("commerce")),
      value(PUBLIC("wallet")),
    ],
    "src/services/wallet/wallet.service.ts": [value(PUBLIC("commerce")), type(PUBLIC("payments"))],
    "src/services/order/order.service.ts": [
      value(PUBLIC("payments")),
      value(PUBLIC("wallet")),
      value(PUBLIC("content")),
      value("src/modules/payments/index.ts"),
    ],
    "src/services/form/form.service.ts": [value(PUBLIC("content"))],
    "src/services/settings/settings.service.ts": [],
    "src/projects/acme/lookups/lookup.service.ts": [value(PUBLIC("commerce"))],
    "src/modules/index.ts": [value(PUBLIC("commerce"))],
    "src/modules/commerce/public/index.ts": [],
    "src/modules/payments/public/index.ts": [],
    "src/modules/payments/index.ts": [],
    "src/modules/wallet/public/index.ts": [],
    "src/modules/content/public/index.ts": [],
  });
  const undeclared = measure(graph).undeclaredDependencies;

  it("🔴 refuses payments → commerce's public entry, naming the edge and both modules", () => {
    expect(undeclared).toContain(
      "payments does not depend on commerce: src/services/payments/payment-method.service.ts -> src/modules/commerce/public/index.ts",
    );
  });

  it("🔴 refuses wallet → commerce's public entry, and a type-only import as a value one", () => {
    expect(undeclared).toContain(
      "wallet does not depend on commerce: src/services/wallet/wallet.service.ts -> src/modules/commerce/public/index.ts",
    );
    expect(undeclared).toContain(
      "wallet does not depend on payments: src/services/wallet/wallet.service.ts -> src/modules/payments/public/index.ts",
    );
  });

  it("allows commerce → payments, wallet and content, and payments → wallet: each is declared", () => {
    // Exactly the three above: no edge from commerce, none payments → wallet,
    // none from the composition root, and none from a project's file.
    expect(undeclared).toHaveLength(3);
    expect(undeclared.filter((edge) => edge.startsWith("commerce "))).toEqual([]);
  });

  it("is none of the other lists: the import goes through the public entry", () => {
    expect(measure(graph).moduleInternals).toEqual([]);
    expect(measure(graph).kernelToModule).toEqual([]);
  });

  it("follows a dependency of a dependency", () => {
    const chain = graphOf({
      "src/services/form/form.service.ts": [value(PUBLIC("wallet")), value(PUBLIC("commerce"))],
      "src/modules/wallet/public/index.ts": [],
      "src/modules/commerce/public/index.ts": [],
    });
    const dependsOn = {
      content: [],
      wallet: [],
      payments: ["wallet"],
      commerce: [],
      engagement: ["payments"],
      chat_bots: [],
      helpdesk: [],
    } as const;
    expect(measure(chain, undefined, undefined, dependsOn).undeclaredDependencies).toEqual([
      "engagement does not depend on commerce: src/services/form/form.service.ts -> src/modules/commerce/public/index.ts",
    ]);
  });

  it("reads the declaration, not three names: with the dependency turned round, so is the verdict", () => {
    const turned = {
      content: [],
      wallet: [],
      payments: ["commerce"],
      commerce: [],
      engagement: ["content"],
      chat_bots: [],
      helpdesk: [],
    } as const;
    const edges = measure(graph, undefined, undefined, turned).undeclaredDependencies;
    expect(edges.filter((edge) => edge.startsWith("payments does not depend on commerce"))).toEqual(
      [],
    );
    expect(edges).toContain(
      "commerce does not depend on payments: src/services/order/order.service.ts -> src/modules/payments/public/index.ts",
    );
    expect(edges).toContain(
      "commerce does not depend on payments: src/services/order/order.service.ts -> src/modules/payments/index.ts",
    );
  });
});

describe("what reaches a composition root (D76.4)", () => {
  const graph = graphOf({
    "src/modules/index.ts": [value("src/modules/commerce/module.ts")],
    "src/modules/first-party-units.ts": [value("src/modules/commerce/unit.ts")],
    "src/modules/selection.ts": [value("src/modules/index.ts")],
    "src/app.ts": [value("src/modules/selection.ts")],
    "src/cli/install.ts": [value("src/data/install.ts")],
    "src/data/install.ts": [value("src/recipes/first-party.ts")],
    "src/recipes/first-party.ts": [value("src/modules/index.ts")],
    "src/services/reports/registry.ts": [value("src/modules/first-party-units.ts")],
    "src/services/admin/uses-the-app.ts": [value("src/app.ts")],
    "src/services/notifications/render/for-contract.ts": [type("src/modules/index.ts")],
    "src/modules/commerce/module.ts": [],
    "src/modules/commerce/unit.ts": [],
  });

  it("names every file that reaches a root, through any file, and no entry point", () => {
    expect(rootReach(graph)).toEqual([
      "src/data/install.ts",
      "src/recipes/first-party.ts",
      "src/services/admin/uses-the-app.ts",
      "src/services/reports/registry.ts",
    ]);
  });

  it("does not count a type-only import, which carries no module to run time", () => {
    expect(rootReach(graph)).not.toContain("src/services/notifications/render/for-contract.ts");
  });

  it("is part of the measurement", () => {
    expect(measure(graph).rootReach).toEqual(rootReach(graph));
  });
});
