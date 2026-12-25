import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { giveSystemRole } from "../helpers/actors.js";
import { makeQueueMocks } from "../helpers/queue-mocks.js";

/**
 * A disabled module's features vanish, and the operator's choices survive it
 * (M70 T70.6).
 *
 * Two apps live in this one process, every module and content alone, built
 * in that order. Which features exist is a property of the APP, so each is
 * asked through its own requests, and the one built second must not change
 * what the first answers. The feature cache is the real one, on the suite's
 * Redis: it is shared by both apps, as it is by every process in production.
 */

// Filled below and not inside the factory: the helpers this file imports reach
// the queues before `makeQueueMocks` is bound (since M81 T81.8 the payments
// module's public entry reaches the media service), and a factory that names
// an import of this file cannot run that early.
const queues = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("../../src/lib/queue/queues.js", () => queues);
Object.assign(queues, makeQueueMocks());
vi.mock("../../src/services/notifications/notify.js", () => ({ notify: vi.fn() }));

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { MODULES } = await import("../../src/modules/index.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { composeSelection } = await import("../../src/modules/locales-unit.js");
const { assertFeatureEnabled, isFeatureEnabled, getFeatureStates } =
  await import("../../src/services/features/feature-flags.service.js");

/** The features commerce and engagement own, from their manifests. */
const offWithContentAlone = MODULES.modules
  .filter((module) => module.id !== "content")
  .flatMap((module) => module.features.map((feature) => feature.key))
  .sort();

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

beforeEach(async () => {
  await resetDatabase();
});

async function superAdmin(): Promise<string> {
  const user = await prisma.user.create({
    data: { email: `features-${Math.random().toString(36).slice(2)}@x.com`, role: "ADMIN" },
  });
  await giveSystemRole(user.id, "super_admin");
  return `access_token=${every.jwt.sign({ userId: user.id })}`;
}

const catalogOf = async (app: FastifyInstance, cookie: string) => {
  const response = await app.inject({ method: "GET", url: "/admin/features", headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return (response.json().features as Array<{ key: string; enabled: boolean }>).map(
    (feature) => feature.key,
  );
};

describe("a disabled module's features vanish (M70 T70.6)", () => {
  it("names, from the manifests, every feature AC1 lists", () => {
    expect(offWithContentAlone).toEqual(
      [
        "catalog",
        "cart",
        "shipping",
        "checkout",
        "coupons",
        "wallet",
        // M81 T81.8: the payer's own routes, the payments module's.
        "payments",
        "forms",
        "helpdesk_tickets",
        // #183 D3: the chat widget's public routes.
        "helpdesk_chat",
        "newsletter",
        "cases",
        "reviews",
        "comments",
        "public_profiles",
        // M81 T81.16: the opt-in chat_bots module's webhook and identities.
        "chat_bots",
      ].sort(),
    );
  });

  it("lists none of them with content alone, and all of them with every module (AC1)", async () => {
    const cookie = await superAdmin();
    const alone = await catalogOf(contentOnly, cookie);
    expect(alone.filter((key) => offWithContentAlone.includes(key))).toEqual([]);
    expect(alone).toEqual(expect.arrayContaining(["content", "search", "menus"]));
    // Asked second, through its own requests: the app built first is not
    // changed by the one built after it.
    const all = await catalogOf(every, cookie);
    expect(all).toEqual(expect.arrayContaining(offWithContentAlone));
    expect(await catalogOf(contentOnly, cookie)).toEqual(alone);
  });

  it("shares one cache between the apps without either reading the other's view", async () => {
    const cookie = await superAdmin();
    // Content alone fills the shared cache first. What it holds must still
    // answer "on" for every-module's default-on commerce features.
    await catalogOf(contentOnly, cookie);
    const response = await every.inject({
      method: "GET",
      url: "/admin/features",
      headers: { cookie },
    });
    const enabled = new Map(
      (response.json().features as Array<{ key: string; enabled: boolean }>).map((feature) => [
        feature.key,
        feature.enabled,
      ]),
    );
    expect(enabled.get("catalog")).toBe(true);
    expect(enabled.get("cart")).toBe(true);
  });

  it("answers a toggle of one exactly as it answers an unknown key (AC2)", async () => {
    const cookie = await superAdmin();
    const toggle = (key: string) =>
      contentOnly.inject({
        method: "PATCH",
        url: `/admin/features/${key}`,
        headers: { cookie },
        payload: { enabled: false },
      });
    const disabled = await toggle("checkout");
    const unknown = await toggle("no_such_feature");
    expect(disabled.statusCode).toBe(404);
    expect(disabled.statusCode).toBe(unknown.statusCode);
    expect(disabled.json().error.code).toBe(unknown.json().error.code);
    expect(await prisma.featureFlag.count()).toBe(0);
  });

  it("keeps the operator's choice through a module being off, and honours it again (AC3)", async () => {
    const cookie = await superAdmin();
    const off = await every.inject({
      method: "PATCH",
      url: "/admin/features/wallet",
      headers: { cookie },
      payload: { enabled: false },
    });
    expect(off.statusCode).toBe(200);

    // Content alone: the feature is not there, and nothing it does touches the row.
    expect(await catalogOf(contentOnly, cookie)).not.toContain("wallet");
    const bulk = await contentOnly.inject({
      method: "PUT",
      url: "/admin/features",
      headers: { cookie },
      payload: { features: { wallet: true } },
    });
    expect(bulk.statusCode).toBeLessThan(500);
    expect(await prisma.featureFlag.findUnique({ where: { key: "wallet" } })).toMatchObject({
      enabled: false,
    });

    // Every module again: still off, as the operator left it.
    const response = await every.inject({
      method: "GET",
      url: "/admin/features",
      headers: { cookie },
    });
    const wallet = (response.json().features as Array<{ key: string; enabled: boolean }>).find(
      (feature) => feature.key === "wallet",
    );
    expect(wallet).toMatchObject({ enabled: false });
  });

  it("answers a kernel path asking for one as disabled, never as a failure (AC4)", async () => {
    const alone = selectModules(["content"]);
    // As a request to an app with content alone reads them: its composition's,
    // which knows the modules it does not run (D76.4).
    await runInComposition(composeSelection(alone, undefined), async () => {
      expect(await isFeatureEnabled("checkout")).toBe(false);
      await expect(assertFeatureEnabled("checkout")).rejects.toMatchObject({ statusCode: 404 });
      // `false`, not missing: callers read `states[key] !== false`.
      const states = await getFeatureStates();
      for (const key of offWithContentAlone) expect(states[key], key).toBe(false);
      expect(states.content).toBe(true);
    });
    await runInComposition(composeSelection(selectModules("all"), undefined), async () => {
      expect(await isFeatureEnabled("checkout")).toBe(true);
    });
  });

  it("advertises none of them publicly with content alone", async () => {
    const config = async (app: FastifyInstance) =>
      (await app.inject({ method: "GET", url: "/config" })).json().features as string[];
    const alone = await config(contentOnly);
    expect(alone.filter((key) => offWithContentAlone.includes(key))).toEqual([]);
    expect(await config(every)).toEqual(expect.arrayContaining(["catalog", "cart"]));
  });
});
