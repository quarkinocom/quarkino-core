import { describe, expect, it } from "vitest";
import type { Worker } from "bullmq";
import { composeUnits } from "../../src/modules/composition.js";
import { FIRST_PARTY_UNITS } from "../../src/modules/first-party-units.js";
import { defineKernel, defineModule } from "../../src/modules/define.js";
import { buildModuleRegistry } from "../../src/modules/registry.js";
import type { ModuleInput, RoutePlugin } from "../../src/modules/types.js";
import { buildFeatureRegistryForTests } from "../../src/services/features/registry.js";
import type { FeatureDefinition } from "../../src/services/features/types.js";
import {
  defineNotificationEvent,
  type NotificationEventDefinition,
} from "../../src/services/notifications/events/define.js";

/**
 * `defineModule` and the module registry (M70 T70.2), on hand-made manifests.
 * What the real manifests own is `module-manifests.test.ts`.
 */

const feature = (key: string, dependsOn?: string[]): FeatureDefinition => ({
  key,
  label: key,
  description: key,
  group: "test",
  defaultEnabled: true,
  ...(dependsOn ? { dependsOn } : {}),
});

/** A distinct, named plugin per call: the registry keys route groups by plugin. */
const plugin = (name: string): RoutePlugin =>
  ({ [name]: async () => {} })[name] as unknown as RoutePlugin;

const startWorker = () => ({}) as unknown as Worker;

const kernel = (extra: Partial<Omit<ModuleInput, "id" | "dependsOn">> = {}) =>
  defineKernel({ label: "Kernel", description: "The kernel", ...extra });

const mod = (id: string, extra: Partial<ModuleInput> = {}) =>
  defineModule({ id, label: `${id} module`, description: `The ${id} module`, ...extra });

describe("defineModule", () => {
  it("fills the optional lists and freezes the manifest (AC6)", () => {
    const content = mod("content", {
      routes: [{ scope: "public", prefix: "/content", plugin: plugin("a") }],
    });
    expect(content.features).toEqual([]);
    expect(content.contributes).toEqual({});
    expect(Object.isFrozen(content)).toBe(true);
    expect(Object.isFrozen(content.routes)).toBe(true);
    expect(Object.isFrozen(content.routes[0])).toBe(true);
    expect(() => {
      (content as { label: string }).label = "changed";
    }).toThrow(TypeError);
    expect(() => {
      (content.routes as unknown[]).push({});
    }).toThrow(TypeError);
    expect(() => {
      (content.routes[0] as { prefix?: string }).prefix = "/elsewhere";
    }).toThrow(TypeError);
  });

  it("copies what it is given, so the caller's own array cannot change it afterwards", () => {
    const routes = [{ scope: "public" as const, prefix: "/a", plugin: plugin("a") }];
    const content = mod("content", { routes });
    routes.push({ scope: "public", prefix: "/b", plugin: plugin("b") });
    expect(content.routes).toHaveLength(1);
  });

  it("copies and freezes every slot's list, not only the ones it knows by name (T72.1)", () => {
    const preferences: never[] = [];
    const commerce = mod("commerce", { contributes: { preferences } });
    preferences.push({} as never);
    expect(commerce.contributes.preferences).toEqual([]);
    expect(Object.isFrozen(commerce.contributes)).toBe(true);
    expect(Object.isFrozen(commerce.contributes.preferences)).toBe(true);
  });

  it("refuses a slot no unit declares where it is composed, naming it (T72.1, M76 D76.8)", () => {
    // A module declares the slots of its own domain, so a manifest alone cannot
    // know them: the key is checked where the units are composed, and a typo
    // stops the boot rather than contributing nothing.
    const stray = { dashboardTiles: [{ key: "sales" }] } as unknown as ModuleInput["contributes"];
    const probe = mod("probe", { contributes: stray });
    expect(() => composeUnits([FIRST_PARTY_UNITS[0]!, probe])).toThrow(
      '"probe" contributes to "dashboardTiles", which no unit known here declares.',
    );
  });

  it("refuses a contribution that is not a list", () => {
    const odd = { reports: { key: "x" } } as unknown as ModuleInput["contributes"];
    expect(() => mod("probe", { contributes: odd })).toThrow(
      'Module "probe" contributes to "reports" something that is not a list.',
    );
  });

  it("refuses a job with no queue, name or run, and one on its own queue (M76 T76.2)", () => {
    const run = async () => {};
    expect(() => mod("commerce", { jobs: [{ queue: "", name: "a", run }] })).toThrow(
      'Module "commerce" declares a job without a queue, a name or a run function.',
    );
    expect(() =>
      mod("commerce", { jobs: [{ queue: "q", name: "a", run: undefined as never }] }),
    ).toThrow('Module "commerce" declares a job without a queue, a name or a run function.');
    expect(() =>
      mod("commerce", {
        workers: [{ queue: "exchange-rate", start: startWorker }],
        jobs: [{ queue: "exchange-rate", name: "refresh", run }],
      }),
    ).toThrow(
      'Module "commerce" declares the job "refresh" on its own queue "exchange-rate": its own ' +
        "worker runs it, so the handler would never be asked.",
    );
    const frozen = mod("commerce", { jobs: [{ queue: "q", name: "a", run }] });
    expect(Object.isFrozen(frozen.jobs)).toBe(true);
    expect(Object.isFrozen(frozen.jobs[0])).toBe(true);
  });

  it("refuses an id that is not snake_case, and the kernel's id", () => {
    expect(() => mod("Content")).toThrow('Module id must be snake_case: "Content"');
    expect(() => mod("shop-front")).toThrow("snake_case");
    expect(() => mod("kernel")).toThrow('"kernel" is not a module id');
  });

  it("refuses an empty label or description", () => {
    expect(() => defineModule({ id: "x", label: " ", description: "d" })).toThrow("needs a label");
    expect(() => defineModule({ id: "x", label: "l", description: "" })).toThrow(
      "needs a description",
    );
  });

  it("refuses a dependency on itself, on the kernel by name, or the same one twice", () => {
    expect(() => mod("content", { dependsOn: ["content"] })).toThrow("depends on itself");
    expect(() => mod("commerce", { dependsOn: ["kernel"] })).toThrow("every module has the kernel");
    expect(() => mod("commerce", { dependsOn: ["content", "content"] })).toThrow(
      'lists "content" in dependsOn twice',
    );
  });

  it("refuses a malformed prefix, an unknown scope, and a /me group outside /me", () => {
    for (const prefix of ["orders", "/orders/", "/Orders", "/or ders", ""]) {
      expect(
        () => mod("commerce", { routes: [{ scope: "admin", prefix, plugin: plugin("a") }] }),
        prefix,
      ).toThrow(/route prefix/);
    }
    expect(() =>
      mod("commerce", {
        routes: [{ scope: "private" as "public", prefix: "/a", plugin: plugin("a") }],
      }),
    ).toThrow('unknown scope: "private"');
    expect(() =>
      mod("commerce", { routes: [{ scope: "me", prefix: "/orders", plugin: plugin("a") }] }),
    ).toThrow('"me" route group under "/orders"');
    expect(() =>
      mod("commerce", { routes: [{ scope: "me", prefix: "/me/orders", plugin: plugin("a") }] }),
    ).not.toThrow();
  });
});

describe("the module registry", () => {
  it("names both modules that claim one id (AC1)", () => {
    const one = defineModule({ id: "content", label: "Content", description: "d" });
    const two = defineModule({ id: "content", label: "Content again", description: "d" });
    expect(() => buildModuleRegistry(kernel(), [one, two])).toThrow(
      'Duplicate module id "content": "Content" and "Content again" both claim it.',
    );
  });

  it("names the module and the unknown dependency (AC2)", () => {
    expect(() =>
      buildModuleRegistry(kernel(), [mod("commerce", { dependsOn: ["catalog"] })]),
    ).toThrow('Module "commerce" depends on an unknown module: "catalog"');
  });

  it("prints a cycle as its path, in the feature registry's shape (AC2)", () => {
    const modules = [mod("a", { dependsOn: ["b"] }), mod("b", { dependsOn: ["a"] })];
    expect(() => buildModuleRegistry(kernel(), modules)).toThrow(
      "Module dependency cycle detected: a → b → a",
    );
    // The same guard, the same shape, for features.
    expect(() => buildFeatureRegistryForTests([feature("a", ["b"]), feature("b", ["a"])])).toThrow(
      "Feature dependency cycle detected: a → b → a",
    );
  });

  it("names both owners of a feature key (AC3)", () => {
    expect(() =>
      buildModuleRegistry(kernel({ features: [feature("search")] }), [
        mod("content", { features: [feature("search")] }),
      ]),
    ).toThrow('Feature "search" is owned by both "kernel" and "content".');
  });

  it("names both claims on one route plugin, whatever the prefixes (AC3)", () => {
    const cartRoutes = plugin("cartRoutes");
    const modules = [
      mod("content"),
      mod("commerce", {
        dependsOn: ["content"],
        routes: [{ scope: "public", prefix: "/cart", plugin: cartRoutes }],
      }),
      mod("engagement", {
        dependsOn: ["content"],
        routes: [{ scope: "public", prefix: "/basket", plugin: cartRoutes }],
      }),
    ];
    expect(() => buildModuleRegistry(kernel(), modules)).toThrow(
      'Route plugin cartRoutes is claimed twice: by "commerce" (public /cart) and by ' +
        '"engagement" (public /basket).',
    );
  });

  it("lets two plugins share a prefix: /me and /content are shared today", () => {
    const registry = buildModuleRegistry(
      kernel({ routes: [{ scope: "me", prefix: "/me", plugin: plugin("profileRoutes") }] }),
      [
        mod("commerce", {
          routes: [{ scope: "me", prefix: "/me", plugin: plugin("meDownloads") }],
        }),
      ],
    );
    expect(registry.units.flatMap((unit) => unit.routes)).toHaveLength(2);
  });

  it("names both owners of a queue, and of a schedule (AC3)", () => {
    const worker = { queue: "report-run" as const, start: startWorker };
    expect(() =>
      buildModuleRegistry(kernel({ workers: [worker] }), [mod("content", { workers: [worker] })]),
    ).toThrow('Queue "report-run" has two workers: "kernel" and "content".');

    const schedule = {
      key: "sweep",
      queue: "report-run" as const,
      install: async () => {},
      alwaysRuns: "a test's",
    };
    expect(() =>
      buildModuleRegistry(kernel({ schedules: [schedule] }), [
        mod("content", { schedules: [{ ...schedule }] }),
      ]),
    ).toThrow('Schedule "sweep" on queue "report-run" is claimed by both "kernel" and "content".');
    // One key on two queues is two schedulers.
    expect(() =>
      buildModuleRegistry(kernel({ schedules: [schedule] }), [
        mod("content", { schedules: [{ ...schedule, queue: "link-check" }] }),
      ]),
    ).not.toThrow();
  });

  it("names both owners of a job on a queue, and refuses one no worker it may rely on runs (M76 T76.2)", () => {
    const worker = { queue: "notification-reminder" as const, start: startWorker };
    const job = { queue: "notification-reminder", name: "price-sample", run: async () => {} };

    // The shape commerce's price sample has: its job, the kernel's worker.
    expect(() =>
      buildModuleRegistry(kernel({ workers: [worker] }), [mod("commerce", { jobs: [job] })]),
    ).not.toThrow();
    expect(() =>
      buildModuleRegistry(kernel({ workers: [worker] }), [
        mod("commerce", { jobs: [job] }),
        mod("engagement", { jobs: [{ ...job }] }),
      ]),
    ).toThrow(
      'Job "price-sample" on queue "notification-reminder" is claimed by both "commerce" and "engagement".',
    );
    // Nobody consumes the queue: the job would wait for ever.
    expect(() => buildModuleRegistry(kernel(), [mod("commerce", { jobs: [job] })])).toThrow(
      'Job "price-sample" of "commerce" rides queue "notification-reminder", which no unit\'s worker consumes.',
    );
    // A module's queue, which the job's module does not depend on.
    expect(() =>
      buildModuleRegistry(kernel(), [
        mod("content", { workers: [worker] }),
        mod("commerce", { jobs: [job] }),
      ]),
    ).toThrow(
      'Job "price-sample" of "commerce" rides queue "notification-reminder", which "content" ' +
        'consumes, and "commerce" does not depend on "content".',
    );
    expect(() =>
      buildModuleRegistry(kernel(), [
        mod("content", { workers: [worker] }),
        mod("commerce", { dependsOn: ["content"], jobs: [job] }),
      ]),
    ).not.toThrow();
  });

  it("refuses a route gated on a feature its module cannot rely on", () => {
    const modules = [
      mod("content", {
        routes: [{ scope: "public", prefix: "/a", feature: "cart", plugin: plugin("a") }],
      }),
      mod("commerce", { dependsOn: ["content"], features: [feature("cart")] }),
    ];
    expect(() => buildModuleRegistry(kernel(), modules)).toThrow(
      '"content" (public /a) is gated on "cart", a feature of "commerce", which "content" does not depend on.',
    );
    expect(() =>
      buildModuleRegistry(kernel(), [
        mod("content", {
          routes: [{ scope: "public", prefix: "/a", feature: "ghost", plugin: plugin("a") }],
        }),
      ]),
    ).toThrow('is gated on "ghost", which no unit declares.');
  });

  it("accepts a gate on a kernel feature or a dependency's, transitively", () => {
    const modules = [
      mod("content", { features: [feature("search")] }),
      mod("commerce", { dependsOn: ["content"], features: [feature("cart")] }),
      mod("marketplace", {
        dependsOn: ["commerce"],
        routes: [
          { scope: "public", prefix: "/a", feature: "search", plugin: plugin("a") },
          { scope: "public", prefix: "/b", feature: "cart", plugin: plugin("b") },
          { scope: "public", prefix: "/c", feature: "admin_search", plugin: plugin("c") },
        ],
      }),
    ];
    expect(() =>
      buildModuleRegistry(kernel({ features: [feature("admin_search")] }), modules),
    ).not.toThrow();
  });

  it("refuses a feature that depends on a feature its module cannot rely on", () => {
    const modules = [
      mod("content", { features: [feature("search", ["cart"])] }),
      mod("commerce", { dependsOn: ["content"], features: [feature("cart")] }),
    ];
    expect(() => buildModuleRegistry(kernel(), modules)).toThrow(
      'Feature "search" of "content" depends on "cart", a feature of "commerce", which "content" does not depend on.',
    );
  });

  it("refuses a schedule that does not say whether a switch stops it (M72 T72.9)", () => {
    const install = async () => {};
    expect(() =>
      mod("content", { schedules: [{ key: "sweep", queue: "report-run", install }] }),
    ).toThrow('schedule "sweep" declares neither a `feature` and `alwaysRuns`');
    expect(() =>
      mod("content", {
        schedules: [
          { key: "sweep", queue: "report-run", install, feature: "search", alwaysRuns: "x" },
        ],
      }),
    ).toThrow('schedule "sweep" declares both a `feature` and `alwaysRuns`');
    // A blank reason is no reason.
    expect(() =>
      mod("content", {
        schedules: [{ key: "sweep", queue: "report-run", install, alwaysRuns: "  " }],
      }),
    ).toThrow("declares neither");
  });

  it("refuses a schedule or an event whose feature its module cannot rely on (M72 T72.9)", () => {
    const install = async () => {};
    const commerce = mod("commerce", { dependsOn: ["content"], features: [feature("cart")] });
    const sweep = { key: "sweep", queue: "report-run" as const, install, feature: "cart" };
    expect(() =>
      buildModuleRegistry(kernel(), [mod("content", { schedules: [sweep] }), commerce]),
    ).toThrow(
      'Schedule "sweep" of "content" serves "cart", which is a feature of "commerce", which "content" does not depend on.',
    );
    expect(() =>
      buildModuleRegistry(kernel(), [
        mod("content", { schedules: [{ ...sweep, feature: "ghost" }] }),
      ]),
    ).toThrow('Schedule "sweep" of "content" serves "ghost", which no unit declares.');

    const event = (eventFeature: NotificationEventDefinition["feature"]) =>
      defineNotificationEvent({
        key: "content.pinged",
        label: "Pinged",
        audience: { admin: true },
        group: "ops_platform",
        transactional: true,
        channels: ["EMAIL_SMTP"],
        variables: [],
        defaults: { subject: "Pinged", body: "Pinged." },
        feature: eventFeature,
      });
    const withEvent = (eventFeature: NotificationEventDefinition["feature"]) =>
      mod("content", { contributes: { notificationEvents: [event(eventFeature)] } });
    expect(() => buildModuleRegistry(kernel(), [withEvent("cart"), commerce])).toThrow(
      'Notification event "content.pinged" of "content" serves "cart", which is a feature of "commerce", which "content" does not depend on.',
    );
    expect(() => buildModuleRegistry(kernel(), [withEvent("ghost")])).toThrow(
      "which no unit declares.",
    );
    // Its own, the kernel's, a dependency's; and a function, read at send.
    expect(() =>
      buildModuleRegistry(kernel({ features: [feature("admin_search")] }), [
        mod("content", {
          features: [feature("search")],
          contributes: { notificationEvents: [event("search")] },
        }),
        mod("commerce", {
          dependsOn: ["content"],
          features: [feature("cart")],
          schedules: [{ ...sweep, feature: "search" }],
          contributes: {
            notificationEvents: [
              { ...event("admin_search"), key: "commerce.a" },
              { ...event(() => "ghost"), key: "commerce.b" },
            ],
          },
        }),
      ]),
    ).not.toThrow();
  });

  it("orders modules after their dependencies, kernel first, and freezes the result", () => {
    const registry = buildModuleRegistry(kernel(), [
      mod("engagement", { dependsOn: ["content"] }),
      mod("commerce", { dependsOn: ["content"] }),
      mod("content"),
    ]);
    expect(registry.units.map((unit) => unit.id)).toEqual([
      "kernel",
      "content",
      "engagement",
      "commerce",
    ]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(Object.isFrozen(registry.modules)).toBe(true);
    expect(() => {
      (registry.modules as unknown[]).push(mod("extra"));
    }).toThrow(TypeError);
    expect(registry.get("commerce")?.dependsOn).toEqual(["content"]);
    expect(registry.get("shop")).toBeUndefined();
  });
});
