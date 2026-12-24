import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * `buildApp` resolves its modules before it builds anything, and says which on
 * its own logger (M70 T70.3 AC3, AC4, AC7): a selection which cannot boot
 * refuses, and one that can is announced. What a selection then registers is
 * `module-composition.test.ts` (T70.4).
 */

const selection = vi.hoisted(() => ({ logged: [] as Array<{ log: unknown; ids: unknown }> }));

vi.mock("../../src/modules/selection.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/modules/selection.js")>();
  type Args = Parameters<typeof original.logModuleSelection>;
  return {
    ...original,
    logModuleSelection: (log: Args[0], chosen: Args[1]) => {
      selection.logged.push({ log, ids: [...chosen.ids] });
      original.logModuleSelection(log, chosen);
    },
  };
});

const { buildApp } = await import("../../src/app.js");

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  selection.logged.length = 0;
  delete process.env.QUARKINO_MODULES;
});

describe("buildApp and its modules", () => {
  it("is every module when nothing is said, and says so on the app's logger (AC1, AC7)", async () => {
    app = await buildApp();
    expect(selection.logged).toEqual([
      { log: app.log, ids: ["content", "wallet", "payments", "commerce", "engagement"] },
    ]);
    // It builds a whole app: 9.5 s of the 15 s default beside a full local run. It gets 60 s.
  }, 60_000);

  it("takes an explicit set and announces exactly it (AC2, AC7)", async () => {
    app = await buildApp({ modules: ["commerce", "content"] });
    // Commerce brings the wallet it pays and refunds with (M80 T80.2), and the
    // payments an order is paid through (M81 T81.7).
    expect(selection.logged).toEqual([
      { log: app.log, ids: ["content", "wallet", "payments", "commerce"] },
    ]);
  });

  it("refuses to build with a set that is missing a dependency, naming the fix (AC3)", async () => {
    await expect(buildApp({ modules: ["commerce"] })).rejects.toThrow(
      'commerce requires content — pass modules: ["content", "wallet", "payments", "commerce"]',
    );
    expect(selection.logged).toEqual([]);
  });

  it("reads QUARKINO_MODULES when no set is passed, and refuses an unknown id (AC4)", async () => {
    process.env.QUARKINO_MODULES = "content,shop";
    await expect(buildApp()).rejects.toThrow(
      "QUARKINO_MODULES names an unknown module: shop. " +
        "The modules this core has are: chat_bots, commerce, content, engagement, helpdesk, payments, wallet.",
    );
    process.env.QUARKINO_MODULES = " Content ";
    app = await buildApp();
    expect(selection.logged.map((entry) => entry.ids)).toEqual([["content"]]);
  });
});
