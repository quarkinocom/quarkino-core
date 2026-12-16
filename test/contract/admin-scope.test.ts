import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Every `/admin` route sits behind the step-up wall (M70 T70.4 AC10, D-002
 * decision 6).
 *
 * The wall is a `preHandler` that the kernel's `/admin` context adds before any
 * admin group registers inside it (`src/routes/admin/index.ts`). A group
 * registered anywhere else at `/admin/…` serves the same paths, publishes the
 * same spec, and collides with nothing. Spike S3 did exactly that with the
 * newsletter's admin group: `openapi.json`, the #1148 pair count and the
 * per-prefix route counts were all unchanged, and two routes had lost the
 * wall. Only WHERE a route was declared differs, so that is what this asserts.
 * For every route whose URL starts with `/admin`, the context it was declared
 * in (`this` inside an `onRoute` hook) carries the guard among its own
 * `preHandler` hooks.
 *
 * The guard is recognised by identity, not by name: `buildStepUpGuard` is
 * wrapped, so every guard it builds is recorded, and a context's hook must be
 * one of those.
 */

interface DeclaredRoute {
  method: unknown;
  url: string;
  /** The context the route was declared in. */
  context: object;
}

const recorded = vi.hoisted(() => ({
  routes: [] as DeclaredRoute[],
  guards: new Set<unknown>(),
}));

vi.mock("../../src/plugins/step-up-guard.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/plugins/step-up-guard.js")>();
  return {
    ...original,
    buildStepUpGuard: (fastify: FastifyInstance) => {
      const guard = original.buildStepUpGuard(fastify);
      recorded.guards.add(guard);
      return guard;
    },
  };
});

vi.mock("fastify", async (importOriginal) => {
  const original = await importOriginal<typeof import("fastify")>();
  const create = original.default;
  const recording = ((options: Parameters<typeof create>[0]) => {
    const app = create(options);
    app.addHook("onRoute", function (this: object, route) {
      recorded.routes.push({ method: route.method, url: route.url, context: this });
    });
    return app;
  }) as typeof create;
  return { ...original, default: recording, fastify: recording };
});

/**
 * A context's own hooks. Fastify keeps them under a symbol it does not export;
 * a child context gets its own copy of its parent's lists when it is created,
 * so what is found here is exactly what runs for a route declared in it.
 */
function preHandlersOf(context: object): unknown[] {
  let symbol: symbol | undefined;
  for (let at: object | null = context; at && !symbol; at = Object.getPrototypeOf(at) as object) {
    symbol = Object.getOwnPropertySymbols(at).find((s) => s.description === "fastify.hooks");
  }
  if (!symbol) {
    throw new Error("Fastify no longer keeps a context's hooks under `fastify.hooks`.");
  }
  const hooks = (context as Record<symbol, { preHandler?: unknown[] } | undefined>)[symbol];
  return hooks?.preHandler ?? [];
}

const isAdmin = (url: string) => url === "/admin" || url.startsWith("/admin/");
/**
 * A `/` route under a prefix is served with and without the slash, and
 * `onRoute` sees it once, without; the spec publishes it with. Compared without.
 */
const unslashed = (path: string) => path.replace(/(.)\/$/, "$1");
const walled = (route: DeclaredRoute) =>
  preHandlersOf(route.context).some((hook) => recorded.guards.has(hook));

let app: FastifyInstance;

beforeAll(async () => {
  const { buildApp } = await import("../../src/app.js");
  app = await buildApp();
  await app.ready();
});

afterAll(async () => {
  await app?.close();
});

describe("the /admin scope (M70 T70.4 AC10)", () => {
  it("builds one wall, for the one /admin context", () => {
    expect(recorded.guards.size).toBe(1);
  });

  it("sees every /admin path the spec publishes, so the check below cannot pass empty", () => {
    const declared = new Set(
      recorded.routes.filter((route) => isAdmin(route.url)).map((route) => unslashed(route.url)),
    );
    const published = Object.keys((app.swagger() as { paths: object }).paths)
      .filter(isAdmin)
      .map((path) => unslashed(path.replace(/\{(\w+)\}/g, ":$1")));
    expect(published.length).toBeGreaterThan(300);
    expect(published.filter((path) => !declared.has(path))).toEqual([]);
  });

  it("declares every /admin route in a context whose preHandlers include the step-up guard", () => {
    const unwalled = recorded.routes
      .filter((route) => isAdmin(route.url) && !walled(route))
      .map((route) => `${String(route.method)} ${route.url}`);
    expect(unwalled).toEqual([]);
  });

  it("walls nothing outside /admin, which is what makes the check above discriminate", () => {
    const outside = recorded.routes.filter((route) => !isAdmin(route.url));
    expect(outside.length).toBeGreaterThan(300);
    expect(outside.filter(walled).map((route) => `${String(route.method)} ${route.url}`)).toEqual(
      [],
    );
  });
});
