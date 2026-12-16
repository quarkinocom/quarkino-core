import { describe, expect, it } from "vitest";
import {
  DEVELOPER_ONLY_KEYS,
  RESOURCES,
  assertDeclaredPermissions,
  isDeclaredPermission,
  permissionGranted,
  resourceProblems,
  staticPermissions,
} from "../../src/services/authz/catalog.js";
import { ACTIONS } from "../../src/services/authz/actions.js";
import { CAPABILITIES } from "../../src/services/authz/capabilities.js";
import { permissionsForCapabilities } from "../../src/services/authz/permission-resolver.js";

/**
 * The generated catalog and its boot guards (M33 T33.2b).
 *
 * The guards are the point, so each is exercised against a deliberately broken
 * declaration rather than only against the real one — a guard that has only
 * ever been seen passing is not a guard.
 */

describe("the static catalog is well-formed", () => {
  it("has no duplicate keys, no unknown actions, no malformed keys", () => {
    expect(resourceProblems(RESOURCES)).toEqual([]);
  });

  it("declares only actions that make sense for the resource", () => {
    const orders = RESOURCES.find((r) => r.key === "orders")!;
    // An order is not published, and a setting is not trashed.
    expect(orders.actions as readonly string[]).not.toContain("publish");
    expect(orders.actions as readonly string[]).toContain("process");
    const settings = RESOURCES.find((r) => r.key === "settings")!;
    expect(settings.actions as readonly string[]).not.toContain("trash");
    expect(settings.actions as readonly string[]).toContain("config");
  });

  it("marks the install tier", () => {
    expect([...DEVELOPER_ONLY_KEYS].sort()).toEqual(["instance", "locales"]);
  });
});

describe("boot guard — a broken declaration cannot reach a request", () => {
  it("names BOTH contributors of a duplicate resource key", () => {
    const problems = resourceProblems([
      { key: "orders", group: "commerce", actions: ["view"] },
      { key: "media", group: "content", actions: ["view"] },
      { key: "orders", group: "people", actions: ["edit"] },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("duplicate resource key");
    expect(problems[0]).toContain("index 0 and 2");
  });

  it("names an unknown action", () => {
    const problems = resourceProblems([
      { key: "orders", group: "commerce", actions: ["manage" as never] },
    ]);
    expect(problems[0]).toContain('unknown action "manage"');
  });

  it("refuses a malformed resource key and an empty action list", () => {
    expect(resourceProblems([{ key: "Orders", group: "c", actions: ["view"] }])[0]).toContain(
      "not a valid resource key",
    );
    expect(resourceProblems([{ key: "orders", group: "c", actions: [] }])[0]).toContain(
      "declares no actions",
    );
  });
});

describe("boot guard — an endpoint cannot declare a permission that does not exist", () => {
  it("fails naming the endpoint and the permission", () => {
    expect(() =>
      assertDeclaredPermissions([
        { endpoint: "GET /admin/orders", permission: "orders.list" },
        { endpoint: "POST /admin/orders/:id/refund", permission: "orders.refnud" },
      ]),
    ).toThrow(/POST \/admin\/orders\/:id\/refund declares "orders\.refnud"/);
  });

  it("passes for every permission the static catalog declares", () => {
    expect(() =>
      assertDeclaredPermissions(
        staticPermissions().map((p) => ({ endpoint: `route for ${p}`, permission: p })),
      ),
    ).not.toThrow();
  });

  it("accepts a content-type permission for a type that does not exist yet", () => {
    // Content types are data. A route declaring `content.blog_post.publish`
    // must boot on an instance that has not created that type yet.
    expect(isDeclaredPermission("content.blog_post.publish")).toBe(true);
    expect(isDeclaredPermission("content.*.publish")).toBe(true);
  });

  it("rejects an action that is not in the vocabulary, on any resource", () => {
    expect(isDeclaredPermission("orders.manage")).toBe(false);
    expect(isDeclaredPermission("content.blog.manage")).toBe(false);
    expect(isDeclaredPermission("orders")).toBe(false);
    expect(isDeclaredPermission("")).toBe(false);
  });

  it("rejects an action a resource does not declare", () => {
    // `publish` is in the vocabulary but an order cannot be published.
    expect(isDeclaredPermission("orders.publish")).toBe(false);
  });
});

describe("the wildcard never resolves the install tier", () => {
  it("refuses a wildcard grant on a developer-only resource", () => {
    // `*.config` is a grant an operator could plausibly hand out. It must not
    // quietly include the install settings.
    expect(permissionGranted(["*.config"], "settings.config")).toBe(true);
    expect(permissionGranted(["*.config"], "instance.config")).toBe(false);
    expect(permissionGranted(["*.*"], "locales.config")).toBe(false);
  });

  it("allows an EXPLICIT grant, which is what holding the developer role means", () => {
    expect(permissionGranted(["instance.config"], "instance.config")).toBe(true);
    expect(permissionGranted(["locales.config"], "locales.config")).toBe(true);
  });

  it("still refuses the substring and sibling-key collisions", () => {
    expect(permissionGranted(["content.blog.view"], "content.blog_post.view")).toBe(false);
    expect(permissionGranted(["orders.view"], "orders.viewer")).toBe(false);
  });
});

describe("legacy capabilities answer permission-shaped questions", () => {
  it("expands every capability into permissions the catalog knows", () => {
    for (const capability of CAPABILITIES) {
      for (const p of permissionsForCapabilities([capability])) {
        expect(isDeclaredPermission(p), `${capability} → ${p}`).toBe(true);
      }
    }
  });

  it("lets an orders:manage holder pass an orders.process check", () => {
    const held = permissionsForCapabilities(["orders:manage"]);
    expect(permissionGranted(held, "orders.process")).toBe(true);
    expect(permissionGranted(held, "users.edit")).toBe(false);
  });

  it("lets a content:manage holder publish any type, present or future", () => {
    const held = permissionsForCapabilities(["content:manage"]);
    expect(permissionGranted(held, "content.blog_post.publish")).toBe(true);
    expect(permissionGranted(held, "content.invented_tomorrow.publish")).toBe(true);
    expect(permissionGranted(held, "orders.process")).toBe(false);
  });

  it("does not let audit:read write the audit log", () => {
    const held = permissionsForCapabilities(["audit:read"]);
    expect(permissionGranted(held, "audit.list")).toBe(true);
    expect(permissionGranted(held, "audit.report")).toBe(true);
    for (const verb of ACTIONS.filter(
      (a) => !["view", "list", "search", "report", "export"].includes(a),
    )) {
      expect(permissionGranted(held, `audit.${verb}`), verb).toBe(false);
    }
  });

  it("does not let a super-admin's set reach the install tier", () => {
    const superAdmin = CAPABILITIES.filter(
      (c) => c !== "instance:manage" && c !== "locales:manage",
    );
    const held = permissionsForCapabilities(superAdmin);
    expect(permissionGranted(held, "instance.config")).toBe(false);
    expect(permissionGranted(held, "locales.config")).toBe(false);
  });
});
