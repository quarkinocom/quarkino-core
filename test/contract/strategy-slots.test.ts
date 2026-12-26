import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { ModuleDefinition } from "../../src/modules/types.js";

/**
 * Strategy slots and declared decoration (M76 T76.6): the four slots, the
 * search engine as the first port, and the call to it as the first
 * decoratable, held from a module outside `src/`.
 */

const { buildApp } = await import("../../src/app.js");
const { prisma, resetDatabase } = await import("../helpers/db.js");
const { logger } = await import("../../src/lib/logger.js");
const { composeUnits } = await import("../../src/modules/composition.js");
const { runInComposition } = await import("../../src/modules/composed.js");
const { defineModule } = await import("../../src/modules/define.js");
const { selectModules } = await import("../../src/modules/selection.js");
const { SEARCH_PROVIDERS, SEARCH_RUN } = await import("../../src/modules/content/public/search.js");
const { SEARCH_PROVIDER_KEY } = await import("../../src/services/search/search.service.js");
const { defineStrategy, defineStrategySlot } =
  await import("../../src/services/strategies/define.js");
const { strategyFor } = await import("../../src/services/strategies/registry.js");
const { defineDecoratable, defineDecorator } =
  await import("../../src/services/decoration/define.js");
const { decorated } = await import("../../src/services/decoration/registry.js");
const { assertDecoratorCallsInner } = await import("../../src/services/decoration/contract.js");

type SearchQuery = import("../../src/modules/content/public/search.js").SearchQuery;
type SearchPage = import("../../src/modules/content/public/search.js").SearchPage;

const FIRST_PARTY = ["content", "commerce", "engagement"] as const;
const compose = (...modules: (string | ModuleDefinition)[]) =>
  composeUnits(selectModules(modules).units);
const unit = (id: string, contributes: ModuleDefinition["contributes"]) =>
  defineModule({ id, label: id, description: `The ${id} probe.`, contributes });

const PAGE: SearchPage = {
  hits: [
    {
      kind: "entry",
      type: "article",
      slug: "from-the-probe",
      title: "From the probe",
      path: "/from-the-probe",
      snippet: "…",
      score: 1,
    },
  ],
  total: 1,
};

describe("a port and a call are held to their shape where they are defined", () => {
  it("refuses a slot with no default, or an implementation that does not implement it", () => {
    const slot = {
      id: "probe.thing.maker",
      since: "1.0.0",
      description: "d",
      implements: (candidate: unknown) => typeof candidate === "function",
    };
    expect(() => defineStrategySlot({ ...slot, defaultKey: "" })).toThrow(/default/);
    const port = defineStrategySlot<() => void>({ ...slot, defaultKey: "plain" });
    expect(() =>
      defineStrategy(port, { key: "broken", label: "Broken", implementation: 42 as never }),
    ).toThrow(/does not implement probe\.thing\.maker/);
  });

  it("refuses a decorator with no integer order", () => {
    const call = defineDecoratable<() => Promise<void>>({
      id: "probe.thing.run",
      since: "1.0.0",
      description: "d",
    });
    expect(() =>
      defineDecorator(call, { key: "probe.x", order: 0.5, decorate: (inner) => inner }),
    ).toThrow(/order/);
  });
});

describe("the composition refuses what could never run", () => {
  const engine = (key: string) =>
    defineStrategy(SEARCH_PROVIDERS, {
      key,
      label: key,
      implementation: { search: () => Promise.resolve(PAGE) },
    });

  it("refuses an implementation of a port no unit composed there declares", () => {
    expect(() => compose(unit("probe_engine", { strategies: [engine("probe")] }))).toThrow(
      /"probe_engine" contributes "content\.search\.provider\/probe" to strategies, which its registry refuses: it implements "content\.search\.provider", which no unit composed here declares/,
    );
  });

  it("refuses an implementation built by hand that does not implement the port, at boot", () => {
    const handmade = { slot: SEARCH_PROVIDERS.id, key: "handmade", label: "H", implementation: {} };
    expect(() =>
      compose(...FIRST_PARTY, unit("probe_handmade", { strategies: [handmade] })),
    ).toThrow(/it does not implement content\.search\.provider/);
  });

  it("refuses a port declared under another unit's id, and one whose owner ships no default", () => {
    const port = (id: string) =>
      defineStrategySlot<object>({
        id,
        since: "1.0.0",
        description: "d",
        defaultKey: "plain",
        implements: () => true,
      });
    expect(() =>
      compose(unit("probe_liar", { strategySlots: [port("content.search.other")] })),
    ).toThrow(
      /"probe_liar" declares the strategy slot "content\.search\.other", whose id names "content"/,
    );
    expect(() =>
      compose(unit("probe_bare", { strategySlots: [port("probe_bare.thing.maker")] })),
    ).toThrow(
      /declares probe_bare\.thing\.maker with the default "plain", which it does not contribute/,
    );
  });

  it("refuses a decorator of an undeclared call, and two at one order (AC4)", () => {
    const wrap = (key: string, order: number) =>
      defineDecorator(SEARCH_RUN, { key, order, decorate: (inner) => inner });
    expect(() => compose(unit("probe_wrap", { decorators: [wrap("probe_wrap.a", 10)] }))).toThrow(
      /it wraps "content\.search\.run", which no unit composed here declares/,
    );
    expect(() =>
      compose(
        ...FIRST_PARTY,
        unit("probe_wrap", { decorators: [wrap("probe_wrap.a", 10), wrap("probe_wrap.b", 10)] }),
      ),
    ).toThrow(/"probe_wrap\.a" and "probe_wrap\.b" both wrap content\.search\.run at order 10/);
  });
});

describe("decoration", () => {
  it("is catalogued under the id a module names, in the `decoratables` slot", () => {
    expect(SEARCH_RUN.id).toBe("content.search.run");
    expect(compose(...FIRST_PARTY).slot("decoratables").entries).toContain(SEARCH_RUN);
  });

  it("fails a decorator's contract test when it never calls what it wraps (AC3)", async () => {
    const replacing = defineDecorator(SEARCH_RUN, {
      key: "probe_wrap.replacing",
      order: 10,
      decorate: () => () => Promise.resolve(PAGE),
    });
    const adding = defineDecorator(SEARCH_RUN, {
      key: "probe_wrap.adding",
      order: 20,
      decorate: (inner) => async (query) => inner({ ...query, text: `${query.text} synonym` }),
    });
    const call = { args: [{} as SearchQuery] as [SearchQuery], returns: PAGE };
    await expect(assertDecoratorCallsInner(replacing, call)).rejects.toThrow(
      /"probe_wrap\.replacing" on content\.search\.run answered without calling the implementation it wraps/,
    );
    await expect(assertDecoratorCallsInner(adding, call)).resolves.toBeUndefined();
  });

  it("wraps in declared order, whatever order the modules are listed in (AC4)", async () => {
    const marking = (id: string, order: number) =>
      unit(id, {
        decorators: [
          defineDecorator(SEARCH_RUN, {
            key: `${id}.mark`,
            order,
            decorate: (inner) => async (query) => inner({ ...query, text: `${query.text}>${id}` }),
          }),
        ],
      });
    const outer = marking("probe_outer", 10);
    const innerMost = marking("probe_inner", 20);
    for (const listed of [
      [...FIRST_PARTY, outer, innerMost],
      [...FIRST_PARTY, innerMost, outer],
    ]) {
      const seen: string[] = [];
      const engine = async (query: SearchQuery) => {
        seen.push(query.text);
        return PAGE;
      };
      await runInComposition(compose(...listed), () =>
        decorated(SEARCH_RUN, engine)({ text: "q" } as SearchQuery),
      );
      // The lower order is the outer wrapper: its change is made first.
      expect(seen).toEqual(["q>probe_outer>probe_inner"]);
    }
  });

  it("is the call itself where no decorator is composed", () => {
    const engine = async () => PAGE;
    runInComposition(compose(...FIRST_PARTY), () => {
      expect(decorated(SEARCH_RUN, engine)).toBe(engine);
    });
  });
});

// --- the search engine, chosen by the setting -------------------------------------

const asked: SearchQuery[] = [];
const probeEngine = unit("probe_engine", {
  strategies: [
    defineStrategy(SEARCH_PROVIDERS, {
      key: "probe",
      label: "The probe's engine",
      implementation: {
        search: (query) => {
          asked.push(query);
          return Promise.resolve(PAGE);
        },
      },
    }),
  ],
});

const WITH = {
  modules: [...FIRST_PARTY, probeEngine],
  app: undefined as unknown as FastifyInstance,
};
const WITHOUT = { modules: [...FIRST_PARTY], app: undefined as unknown as FastifyInstance };

beforeAll(async () => {
  WITH.app = await buildApp({ modules: WITH.modules });
  WITHOUT.app = await buildApp({ modules: WITHOUT.modules });
  await Promise.all([WITH.app.ready(), WITHOUT.app.ready()]);
});
afterAll(async () => {
  await WITH.app?.close();
  await WITHOUT.app?.close();
  await resetDatabase();
});
beforeEach(async () => {
  await resetDatabase();
  asked.length = 0;
});

const chooseEngine = (key: string) =>
  prisma.setting.upsert({
    where: { key: SEARCH_PROVIDER_KEY },
    update: { value: key },
    create: {
      key: SEARCH_PROVIDER_KEY,
      group: "search",
      label: "Engine",
      type: "TEXT",
      value: key,
    },
  });
const searchFor = (app: FastifyInstance, q: string) =>
  app.inject({ method: "GET", url: `/search?q=${encodeURIComponent(q)}` });

describe("content.search.provider", () => {
  it("answers with the built-in engine while the setting names it, as before (AC1)", async () => {
    await chooseEngine("postgres");
    const res = await searchFor(WITH.app, "anything");
    expect(res.statusCode).toBe(200);
    expect(res.json().results).toEqual([]);
    expect(asked).toEqual([]);
    expect(
      runInComposition(compose(...FIRST_PARTY), () => strategyFor(SEARCH_PROVIDERS, "postgres")),
    ).toBeDefined();
  });

  it("reaches the engine the setting names, handing it the reader's entitlements (AC2)", async () => {
    await chooseEngine("probe");
    const res = await searchFor(WITH.app, "hello");
    expect(res.json().results.map((hit: { slug: string }) => hit.slug)).toEqual(["from-the-probe"]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ text: "hello", storefront: null });
    // The reader, whole: their keys alone would not say which shop sold them (#336).
    const { reader } = asked[0]!;
    const entry = (data: object) => ({ organizationId: "org_root", data });
    expect(reader.allows(entry({}))).toBe(true);
    expect(reader.allows(entry({ requires_entitlement: "content.read" }))).toBe(false);
    expect(reader.allows(entry({ early_access_until: "2099-01-01" }))).toBe(false);
  });

  it("falls back to the built-in engine, with a logged warning, where its module is off (AC2)", async () => {
    await chooseEngine("probe");
    const warn = vi.spyOn(logger, "warn");
    try {
      const res = await searchFor(WITHOUT.app, "hello");
      expect(res.statusCode).toBe(200);
      expect(res.json().results).toEqual([]);
      expect(asked).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        { setting: SEARCH_PROVIDER_KEY, provider: "probe" },
        expect.stringContaining("the built-in postgres engine answers"),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("still refuses an empty query before any engine is asked", async () => {
    await chooseEngine("probe");
    expect((await searchFor(WITH.app, "   ")).statusCode).toBe(400);
    expect(asked).toEqual([]);
  });
});
