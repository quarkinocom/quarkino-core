import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { defineModule } from "../../src/modules/define.js";

/**
 * What an app serves is what its modules declare, and nothing of a module that
 * is off (M70 T70.4, D-002 decision 5).
 *
 * Apps are built with explicit selections: every module, content alone, and a
 * probe module with no dependencies, which is the only way to run WITHOUT
 * content, because every first-party module depends on it. Each app's routes
 * are recorded as it registers them, and every route is attributed to the
 * unit whose group declared it. So "a commerce path" is taken from the
 * manifests, never from a list typed here.
 */

type Route = { method: string | string[]; url: string };

const recorded = vi.hoisted(() => ({ routes: new Map<object, Route[]>() }));
const flushers = vi.hoisted(() => ({ started: 0, stopped: 0 }));

vi.mock("fastify", async (importOriginal) => {
  const original = await importOriginal<typeof import("fastify")>();
  const create = original.default;
  const recording = ((options: Parameters<typeof create>[0]) => {
    const app = create(options);
    const routes: Route[] = [];
    recorded.routes.set(app, routes);
    app.addHook("onRoute", (route) => {
      routes.push(route as unknown as Route);
    });
    return app;
  }) as typeof create;
  return { ...original, default: recording, fastify: recording };
});

/** Each SEO flusher, counted as it starts and as it is stopped. */
function counted<T extends (...args: never[]) => () => Promise<void>>(start: T): T {
  return ((...args: Parameters<T>) => {
    const stop = start(...args);
    flushers.started += 1;
    return async () => {
      flushers.stopped += 1;
      await stop();
    };
  }) as T;
}

vi.mock("../../src/services/seo/redirect-resolver.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/services/seo/redirect-resolver.js")>();
  return { ...original, startRedirectHitFlusher: counted(original.startRedirectHitFlusher) };
});
vi.mock("../../src/services/seo/short-link-resolver.js", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/services/seo/short-link-resolver.js")>();
  return { ...original, startShortLinkClickFlusher: counted(original.startShortLinkClickFlusher) };
});

const { buildApp } = await import("../../src/app.js");
const { groupOfRoute } = await import("../../src/modules/compose.js");

/** A module that declares nothing and needs nothing: an app with it has no content. */
const probe = defineModule({
  id: "composition_probe",
  label: "Composition probe",
  description: "Declares nothing, so an app can be built without the content module.",
});

const methods = (route: Route) => [route.method].flat();
/**
 * A route's URL as the spec writes it. A `/` route under a prefix is served
 * with and without the slash, and `onRoute` sees it once, without; the spec
 * publishes it with. So both sides are compared without it.
 */
const unslashed = (path: string) => path.replace(/(.)\/$/, "$1");
const specPath = (url: string) => unslashed(url.replace(/:(\w+)/g, "{$1}"));
const paths = (app: FastifyInstance) =>
  new Set(Object.keys((app.swagger() as { paths: object }).paths));

/** The unit that declared each route of an app, or `undefined` for a plugin's own. */
function ownersOf(app: FastifyInstance): Array<{ route: Route; unit: string | undefined }> {
  return recorded.routes.get(app)!.map((route) => ({ route, unit: groupOfRoute(route)?.unit.id }));
}

/** Every plugin name in `printPlugins()`, at any depth. */
function pluginNames(app: FastifyInstance): string[] {
  return app
    .printPlugins()
    .split("\n")
    .map((line) => line.replace(/^[\s│├└─┬]+/, "").replace(/ \d+ ms$/, ""))
    .filter(Boolean);
}

/** A context's own hooks, by type, as function names. */
function hookNames(app: FastifyInstance): Record<string, string[]> {
  const symbol = Object.getOwnPropertySymbols(app).find((s) => s.description === "fastify.hooks");
  if (!symbol) throw new Error("Fastify no longer keeps a context's hooks under `fastify.hooks`.");
  const hooks = (app as unknown as Record<symbol, Record<string, unknown> | undefined>)[symbol];
  if (!hooks) throw new Error("the app has no hooks object under `fastify.hooks`.");
  return Object.fromEntries(
    Object.entries(hooks)
      .filter(([, list]) => Array.isArray(list))
      .map(([type, list]) => [type, (list as Array<{ name: string }>).map((fn) => fn.name)]),
  );
}

let every: FastifyInstance;
let contentOnly: FastifyInstance;

beforeAll(async () => {
  every = await buildApp({ modules: "all" });
  contentOnly = await buildApp({ modules: ["content"] });
  await every.ready();
  await contentOnly.ready();
});

afterAll(async () => {
  await every?.close();
  await contentOnly?.close();
});

describe("routes come from the enabled modules only (AC2)", () => {
  it("attributes every route of the full app to a unit, so the lists below are the manifests'", () => {
    const owners = ownersOf(every);
    expect(owners.length).toBeGreaterThan(700);
    const units = new Set(owners.map((owner) => owner.unit));
    expect([...units].sort()).toEqual([
      // Opt-in, and in the full app (M81 T81.16).
      "chat_bots",
      "commerce",
      "content",
      "engagement",
      // Opt-in, and in the full app (#182 C5a): the desk's /admin routes.
      "helpdesk",
      "kernel",
      "payments",
      "wallet",
      undefined,
    ]);
  });

  it("publishes no commerce or engagement path with content alone, and every kernel and content one", () => {
    const owners = ownersOf(every);
    const kept = new Set(
      owners
        .filter((owner) => owner.unit === "kernel" || owner.unit === "content")
        .map((owner) => specPath(owner.route.url)),
    );
    const published = paths(every);
    const expected = [...published].filter((path) => kept.has(unslashed(path))).sort();
    const dropped = [...published].filter((path) => !kept.has(unslashed(path)));

    expect(dropped.length).toBeGreaterThan(100);
    expect([...paths(contentOnly)].sort()).toEqual(expected);
  });

  it("registers exactly the kernel's and content's routes, method by method", () => {
    const key = (route: Route) => `${methods(route).join(",")} ${route.url}`;
    const expected = ownersOf(every)
      .filter(
        (owner) =>
          !["wallet", "payments", "commerce", "engagement", "chat_bots", "helpdesk"].includes(
            owner.unit ?? "",
          ),
      )
      .map((owner) => key(owner.route))
      .sort();
    expect(recorded.routes.get(contentOnly)!.map(key).sort()).toEqual(expected);
  });
});

describe("a disabled module's path is an unknown path (AC3)", () => {
  // [method, the route as its module declares it, a request for it, a request
  // for a path no module has ever declared]. The last row sits under
  // `/content`, a prefix content itself still serves.
  it.each([
    ["GET", "/cart/", "/cart/", "/cartx/"],
    ["POST", "/checkout/", "/checkout/", "/checkoutx/"],
    ["GET", "/me/wallets/", "/me/wallets/", "/me/walletsx/"],
    ["GET", "/admin/orders/", "/admin/orders/", "/admin/ordersx/"],
    [
      "POST",
      "/forms/:slug/submissions",
      "/forms/contact/submissions",
      "/formsx/contact/submissions",
    ],
    [
      "GET",
      "/content/:typeKey/:slug/reviews",
      "/content/article/hello/reviews",
      "/content/article/hello/reviewsx",
    ],
  ] as const)(
    "%s %s answers exactly as a path that never existed",
    async (method, route, url, unknown) => {
      // A real route of the full app that went away, not one that never existed.
      expect(every.hasRoute({ method, url: route })).toBe(true);
      expect(contentOnly.hasRoute({ method, url: route })).toBe(false);

      const payload = method === "POST" ? {} : undefined;
      const disabled = await contentOnly.inject({ method, url, payload });
      const never = await contentOnly.inject({ method, url: unknown, payload });
      const headers = (response: typeof disabled) => {
        const { date: _date, ...rest } = response.headers;
        return rest;
      };
      expect(disabled.statusCode).toBe(404);
      expect(disabled.statusCode).toBe(never.statusCode);
      expect(headers(disabled)).toEqual(headers(never));
      expect(disabled.body).toBe(never.body);
    },
  );
});

describe("a disabled module adds no attack surface (AC8)", () => {
  const disabledGroups = () =>
    ownersOf(every).filter((owner) => owner.unit === "commerce" || owner.unit === "engagement");

  it("has none of its routes, so none of its guards, hooks or rate-limit tiers", () => {
    const present = disabledGroups()
      .flatMap(({ route }) => methods(route).map((method) => ({ method, url: route.url })))
      .filter((route) => contentOnly.hasRoute(route))
      .map((route) => `${route.method} ${route.url}`);
    expect(disabledGroups().length).toBeGreaterThan(100);
    expect(present).toEqual([]);
  });

  it("registers none of its plugins", async () => {
    const { MODULES } = await import("../../src/modules/index.js");
    const enabled = new Set(
      MODULES.units
        .filter((unit) => unit.id === "kernel" || unit.id === "content")
        .flatMap((unit) => unit.routes.map((group) => group.plugin.name)),
    );
    const disabled = MODULES.units
      .filter((unit) => unit.id === "commerce" || unit.id === "engagement")
      .flatMap((unit) => unit.routes.map((group) => group.plugin.name))
      .filter((name) => !enabled.has(name));
    const names = new Set(pluginNames(contentOnly));
    expect(disabled.length).toBeGreaterThan(40);
    expect(disabled.every((name) => pluginNames(every).includes(name))).toBe(true);
    expect(disabled.filter((name) => names.has(name))).toEqual([]);
  });

  it("leaves the root exactly as the full app has it: the same hooks and decorators", () => {
    // Non-empty, or two empty readings would agree.
    expect(hookNames(every).onRequest?.length).toBeGreaterThan(3);
    expect(hookNames(contentOnly)).toEqual(hookNames(every));
    expect(Object.keys(contentOnly).sort()).toEqual(Object.keys(every).sort());
  });
});

describe("the root is unchanged, and modules come after it (AC9)", () => {
  it("registers the app's plugins in their order, and the routes last", () => {
    const top = every
      .printPlugins()
      .split("\n")
      .filter((line) => /^[├└]─[─┬] /.test(line))
      .map((line) =>
        line
          .replace(/^[├└]─[─┬] /, "")
          .replace(/ \d+ ms$/, "")
          .replace(/-auto-\d+$/, ""),
      )
      .filter((name) => name !== "bound _after");
    expect(top).toEqual([
      "validation",
      "envPlugin",
      // B7: after the config its token is in, and before any plugin that adds a
      // route, so every route is timed.
      "metricsPlugin",
      "securityPlugin",
      "corsPlugin",
      "rateLimitPlugin",
      // #222: before the routes whose lists declare counts.
      "list-counts",
      "multipartPlugin",
      "authPlugin",
      // M81 T81.13: a service client's key, after the plugin whose guards it stands beside.
      "clientAuthPlugin",
      "localePlugin",
      "clientVersionPlugin",
      "idempotencyPlugin",
      // M81 T81.3: the hub of live connections. BEFORE the socket plugin since
      // M81 T81.4: each adds a `preClose` hook, they run in this order, and the
      // hub's must tell a socket `rt.shutdown` before the plugin's closes it.
      "realtimePlugin",
      "@fastify/websocket",
      "swaggerPlugin",
      "errorHandlerPlugin",
      "storefrontPlugin",
      "responseShapeProbePlugin",
      "registerRoutes",
    ]);
  });
});

describe("module lifecycles (AC4)", () => {
  it("starts content's flushers when content is on, and stops them when the app closes", async () => {
    flushers.started = 0;
    flushers.stopped = 0;
    const app = await buildApp({ modules: ["content"] });
    expect(flushers.started).toBe(0);
    await app.ready();
    expect(flushers).toEqual({ started: 2, stopped: 0 });
    await app.close();
    expect(flushers).toEqual({ started: 2, stopped: 2 });
  });

  it("never starts them without content", async () => {
    flushers.started = 0;
    flushers.stopped = 0;
    const app = await buildApp({ modules: [probe] });
    await app.ready();
    await app.close();
    expect(flushers).toEqual({ started: 0, stopped: 0 });
    expect(ownersOf(app).some((owner) => owner.unit === "content")).toBe(false);
  });
});
