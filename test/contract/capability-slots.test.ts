import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../../src/app.js";
import { syncReferenceData } from "../../src/data/reference/sync.js";
import { runInComposition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import { defineCatalogue } from "../../src/i18n/catalogue.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import { CAPABILITIES, type AnyCapability } from "../../src/services/authz/capabilities.js";
import {
  composedCapabilities,
  defineCapability,
} from "../../src/services/authz/capability-registry.js";
import { resolveCapabilities } from "../../src/services/authz/capability-resolver.js";
import { SYSTEM_ROLES } from "../../src/services/authz/system-roles.js";
import { asAdmin } from "../helpers/actors.js";
import { prisma, resetDatabase } from "../helpers/db.js";

/**
 * Capabilities: the kernel's, and each module's own (M72 T72.5).
 *
 * A unit declares the capabilities its guards check, and which system roles
 * hold each by default. The system roles' grants are reference data, so a
 * capability a module brings reaches them on the next sync, with no
 * migration; a guard naming one no enabled unit declares stops the boot; and
 * a module that is off keeps its grants and shows none of them.
 */

const keysOf = (units: readonly { contributes: { capabilities?: readonly { key: string }[] } }[]) =>
  units.flatMap((unit) => (unit.contributes.capabilities ?? []).map((entry) => entry.key));

const grantsOf = async (roleKey: string) =>
  (
    await prisma.role.findUniqueOrThrow({
      where: { key: roleKey },
      select: { capabilities: { select: { capability: true } } },
    })
  ).capabilities
    .map((grant) => grant.capability)
    .sort();

// --- A module from outside the core: a capability, and a route guarded on it.

const PROBE_CAPABILITY = defineCapability({
  key: "probe_refunds:manage",
  grantedTo: ["developer", "super_admin"],
});
const probe = defineModule({
  id: "probe_access",
  label: "Probe access",
  description: "Declares one capability and guards one admin route on it.",
  dependsOn: [],
  contributes: {
    capabilities: [PROBE_CAPABILITY],
    // Its name, from its own catalogue (#20 D14).
    messages: [
      defineCatalogue({
        unit: "probe_access",
        locale: "en",
        messages: { "probe_access_capability.probe_refunds.manage": "Manage probe refunds" },
      }),
      defineCatalogue({
        unit: "probe_access",
        locale: "fa",
        messages: {
          "probe_access_capability.probe_refunds.manage": "مدیریت بازپرداخت‌های آزمایشی",
        },
      }),
    ],
  },
  routes: [
    {
      scope: "admin",
      prefix: "/probe-refunds",
      plugin: async (fastify: FastifyInstance) => {
        fastify.addHook("onRequest", fastify.authenticateAdmin);
        fastify.get(
          "/",
          {
            onRequest: fastify.requireCapability(PROBE_CAPABILITY.key, "GET /admin/probe-refunds"),
            schema: { hide: true },
          },
          async () => ({ ok: true }),
        );
      },
    },
  ],
});

describe("every module enabled: the capabilities the core had (AC1)", () => {
  it("composes exactly the tuple, each capability declared by one unit", () => {
    const all = composeUnits(selectModules("all").units);
    const composed = runInComposition(all, () => composedCapabilities().map((d) => d.key));
    expect([...composed].sort()).toEqual([...CAPABILITIES].sort());
    const declared = keysOf(MODULES.units);
    expect(declared).toHaveLength(CAPABILITIES.length);
    expect(new Set(declared).size).toBe(CAPABILITIES.length);
  });

  it("gives every capability a module owns to the roles the specs name, and no other", () => {
    const all = composeUnits(selectModules("all").units);
    for (const declaration of runInComposition(all, () => composedCapabilities())) {
      const holders = SYSTEM_ROLES.filter((role) =>
        (role.capabilities as readonly string[]).includes(declaration.key),
      ).map((role) => role.key);
      expect(declaration.grantedTo, declaration.key).toEqual(holders);
    }
  });

  // A reset and a sync of every role: 0.6 s here, and past the 15 s default on
  // the runner while the pipeline's images were being built beside it (7933).
  it("syncs every system role's grants to exactly its spec", async () => {
    await resetDatabase();
    await syncReferenceData(prisma, { modules: "all", only: ["authz.system-roles"] });
    for (const spec of SYSTEM_ROLES) {
      expect(await grantsOf(spec.key), spec.key).toEqual([...spec.capabilities].sort());
    }
  }, 60_000);
});

describe("a module's capability reaches its roles with no migration (AC2)", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    await resetDatabase();
    // The upgrade: the sync, with the module enabled.
    await syncReferenceData(prisma, { modules: ["content", probe], only: ["authz.system-roles"] });
    app = await buildApp({ modules: ["content", probe] });
    await app.ready();
  });
  afterAll(async () => app?.close());

  it("is granted to the roles it names, and to none it does not", async () => {
    expect(await grantsOf("super_admin")).toContain(PROBE_CAPABILITY.key);
    expect(await grantsOf("developer")).toContain(PROBE_CAPABILITY.key);
    expect(await grantsOf("editor")).not.toContain(PROBE_CAPABILITY.key);
  });

  it("is held by a super-admin, and passes the guard that checks it", async () => {
    const admin = await asAdmin(app);
    expect(await resolveCapabilities(admin.id)).toContain(PROBE_CAPABILITY.key);
    const res = await app.inject({
      method: "GET",
      url: "/admin/probe-refunds",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);

    const editor = await asAdmin(app, ["content:manage"]);
    const refused = await app.inject({
      method: "GET",
      url: "/admin/probe-refunds",
      headers: { cookie: editor.cookie },
    });
    expect(refused.statusCode).toBe(403);
  });

  it("is in the role editor's catalogue, owned by its module", async () => {
    const admin = await asAdmin(app);
    const res = await app.inject({
      method: "GET",
      url: "/admin/roles/capabilities",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(
      (res.json().capabilities as { key: string }[]).find((c) => c.key === PROBE_CAPABILITY.key),
    ).toEqual({
      key: PROBE_CAPABILITY.key,
      // Named from the module's own catalogue (#20 D14).
      label: "Manage probe refunds",
      labelKey: "probe_access_capability.probe_refunds.manage",
      owner: "probe_access",
      grantedTo: ["developer", "super_admin"],
      developerOnly: false,
    });
  });
});

describe("a guard nobody could pass stops the boot (AC3)", () => {
  const guarded = (id: string, guard: (fastify: FastifyInstance) => unknown) =>
    defineModule({
      id,
      label: "Probe guard",
      description: "Guards one admin route on something no enabled unit declares.",
      dependsOn: ["content"],
      routes: [
        {
          scope: "admin",
          prefix: `/${id.replace(/_/g, "-")}`,
          plugin: async (fastify: FastifyInstance) => {
            fastify.addHook("onRequest", fastify.authenticateAdmin);
            fastify.get(
              "/",
              { onRequest: guard(fastify) as never, schema: { hide: true } },
              async () => ({ ok: true }),
            );
          },
        },
      ],
    });

  it("names the route and the capability no unit here declares", async () => {
    const app = await buildApp({
      modules: [
        "content",
        guarded("probe_ghost", (fastify) =>
          fastify.requireCapability("ghost:haunt" as AnyCapability, "GET /admin/probe-ghost"),
        ),
      ],
    });
    await expect(app.ready()).rejects.toThrow(
      'GET /admin/probe-ghost requires the capability "ghost:haunt"',
    );
    await app.close();
    // It builds and boots a whole app: 0.9 s here. They get 60 s, as the other
    // app-building cases do on the runner.
  }, 60_000);

  it("names the route and a permission only a disabled module's capability grants", async () => {
    const orders = guarded("probe_orders", (fastify) =>
      fastify.requirePermission("orders.list", "GET /admin/probe-orders"),
    );
    const without = await buildApp({ modules: ["content", orders] });
    await expect(without.ready()).rejects.toThrow(
      'GET /admin/probe-orders requires the permission "orders.list"',
    );
    await without.close();
    // With commerce, which declares `orders:manage`, the same route boots.
    const withCommerce = await buildApp({ modules: ["content", "commerce", orders] });
    await expect(withCommerce.ready()).resolves.toBeDefined();
    await withCommerce.close();
    // Two whole apps built and booted: 2.3 s here, and 18.4 s on the runner,
    // past the 15 s default (7792).
  }, 60_000);

  it("keeps a typo in a core guard a compile error", () => {
    const check = (fastify: FastifyInstance) =>
      // @ts-expect-error -- not a capability: the core's keep their literal union.
      fastify.requireCapability("orders:manag");
    expect(typeof check).toBe("function");
  });
});

describe("commerce disabled: its capabilities are kept and not offered (AC4)", () => {
  let app: FastifyInstance;
  let roleId: string;

  beforeAll(async () => {
    app = await buildApp({ modules: ["content", "engagement"] });
    await app.ready();
  });
  afterAll(async () => app?.close());
  beforeEach(async () => {
    await resetDatabase();
    await syncReferenceData(prisma, { modules: "all", only: ["authz.system-roles"] });
    roleId = (
      await prisma.role.create({
        data: {
          key: "warehouse",
          name: "Warehouse",
          level: 20,
          capabilities: {
            create: [{ capability: "orders:manage" }, { capability: "menus:manage" }],
          },
        },
      })
    ).id;
  });

  const as = async () => asAdmin(app);

  it("lists none of commerce's in the role editor's catalogue", async () => {
    const admin = await as();
    const res = await app.inject({
      method: "GET",
      url: "/admin/roles/capabilities",
      headers: { cookie: admin.cookie },
    });
    const listed = res.json().capabilities as { key: string; owner: string }[];
    const commerce = keysOf(MODULES.units.filter((unit) => unit.id === "commerce"));
    expect(listed.filter((entry) => commerce.includes(entry.key))).toEqual([]);
    expect(listed.find((entry) => entry.key === "menus:manage")?.owner).toBe("content");
    // The kernel's until M76 T76.2 (#1288): each follows the routes it guards.
    expect(listed.find((entry) => entry.key === "content:manage")?.owner).toBe("content");
    expect(listed.find((entry) => entry.key === "specs:manage")?.owner).toBe("content");
    expect(listed.find((entry) => entry.key === "translation_review:manage")?.owner).toBe(
      "content",
    );
    expect(listed.find((entry) => entry.key === "forms:manage")?.owner).toBe("engagement");
  });

  it("keeps a role's commerce grant through an edit, and does not show it", async () => {
    const admin = await as();
    const put = await app.inject({
      method: "PUT",
      url: `/admin/roles/${roleId}/capabilities`,
      headers: { cookie: admin.cookie },
      payload: { capabilities: ["menus:manage", "taxonomy:manage"] },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().role.capabilities).toEqual(["menus:manage", "taxonomy:manage"]);
    const stored = await prisma.roleCapability.findMany({ where: { roleId } });
    expect(stored.map((grant) => grant.capability).sort()).toEqual([
      "menus:manage",
      "orders:manage",
      "taxonomy:manage",
    ]);
  });

  it("refuses to grant one of commerce's while commerce is off", async () => {
    const admin = await as();
    const put = await app.inject({
      method: "PUT",
      url: `/admin/roles/${roleId}/capabilities`,
      headers: { cookie: admin.cookie },
      payload: { capabilities: ["menus:manage", "coupons:manage"] },
    });
    expect(put.statusCode).toBe(422);
    expect(JSON.stringify(put.json())).toContain("coupons:manage");
  });

  it("leaves the system roles' commerce grants where they are, and reports them", async () => {
    const report = await syncReferenceData(prisma, {
      modules: ["content", "engagement"],
      only: ["authz.system-roles"],
    });
    expect(await grantsOf("fulfillment")).toEqual(
      [...SYSTEM_ROLES.find((role) => role.key === "fulfillment")!.capabilities].sort(),
    );
    expect(report.kept?.find((entry) => entry.module === "commerce")?.kept).toContainEqual({
      what: "role grants of its capabilities",
      // The warehouse role's one, and the developer's, super-admin's and
      // fulfilment's grants of commerce's twenty-four.
      count: await prisma.roleCapability.count({
        where: {
          capability: { in: keysOf(MODULES.units.filter((unit) => unit.id === "commerce")) },
        },
      }),
    });
  });
});

describe("a custom role is never the sync's (AC6)", () => {
  it("keeps exactly its grants through every sync, whatever the modules", async () => {
    await resetDatabase();
    const role = await prisma.role.create({
      data: {
        key: "auditor",
        name: "Auditor",
        level: 20,
        capabilities: { create: [{ capability: "audit:read" }, { capability: "orders:manage" }] },
      },
    });
    for (const modules of ["all", ["content"], ["content", probe]] as const) {
      await syncReferenceData(prisma, { modules: modules as never, only: ["authz.system-roles"] });
      expect(await grantsOf("auditor"), JSON.stringify(modules)).toEqual([
        "audit:read",
        "orders:manage",
      ]);
    }
    expect(role.isSystem).toBe(false);
  });
});

describe("a declaration is held to the vocabulary's rules", () => {
  it("refuses a malformed key, a role that is not a system role, and a grant past the developer", () => {
    expect(() => defineCapability({ key: "Probe:Manage", grantedTo: [] })).toThrow(
      /<resource>:<verb>/,
    );
    expect(() =>
      defineCapability({ key: "probe:manage", grantedTo: ["developer", "warehouse" as never] }),
    ).toThrow(/"warehouse", which is not a system role/);
    expect(() => defineCapability({ key: "probe:manage", grantedTo: ["super_admin"] })).toThrow(
      /not to "developer"/,
    );
    expect(() =>
      defineCapability({ key: "instance:manage", grantedTo: ["developer", "super_admin"] }),
    ).toThrow(/developer-only/);
  });

  it("refuses a second owner of one key, naming both", () => {
    const impostor = defineModule({
      id: "probe_impostor",
      label: "Probe impostor",
      description: "Declares a capability commerce already declares.",
      dependsOn: ["commerce"],
      contributes: {
        capabilities: [defineCapability({ key: "orders:manage", grantedTo: [] })],
      },
    });
    expect(() => composeUnits(selectModules(["content", "commerce", impostor]).units)).toThrow(
      '"orders:manage" is contributed to capabilities twice: by "commerce" and by "probe_impostor".',
    );
  });
});
