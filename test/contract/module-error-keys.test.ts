import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODULE_LIST, MODULE_LIST_JSON, moduleFolders } from "../../scripts/error-keys/modules.js";
import { meteredLookupModule } from "../fixtures/modules/metered-lookup/module.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";
import { probeFilters } from "../fixtures/modules/probe-filters/module.js";

const { buildApp } = await import("../../src/app.js");
const { defineModule } = await import("../../src/modules/define.js");
const { FIRST_PARTY_MODULES } = await import("../../src/modules/index.js");
const { ERROR_KEYS } = await import("../../src/i18n/error-keys.generated.js");
const { errorKeysOf, installPublishedErrorKeys, publishedErrorKeys } =
  await import("../../src/i18n/error-keys.js");
const { expectError } = await import("../helpers/contract.js");

/**
 * The error keys of a module outside the core (#1381).
 *
 * The core's list is read from the core and published by every instance. A
 * module that is not part of it has a list of its own beside its `module.ts`,
 * hands it over as `errorKeys`, and an instance that runs the module publishes
 * the two together. `scripts/gen-error-keys.ts` writes the lists and its
 * `--check` holds them; what is held here is the other half: that a list
 * handed over reaches the document and the test helper, and that the core's
 * document does not move for it.
 */
// M81 T81.6's streamed answer added four keys to the reference module's two.
const OWN = [
  "metered_lookup.already_answering",
  "metered_lookup.not_found",
  "metered_lookup.not_running",
  "metered_lookup.provider_cannot_stream",
  "metered_lookup.provider_failed",
  "metered_lookup.provider_missing",
  // Handed to the core's `tooManyRequests` and declared beside the module.ts (#1419).
  "metered_lookup.too_many",
];
const keysIn = (app: FastifyInstance): unknown =>
  (app.swagger() as unknown as Record<string, unknown>)["x-error-keys"];

/**
 * The three instances every case below reads, built once: each is a whole
 * application, and building one inside a case spent most of the case's time
 * limit on a loaded runner. None is the full first-party build. What is held
 * is which lists an instance publishes, and that turns on whether a module
 * outside the core is among its units, not on how many of the core's are.
 *
 * `published` is what `expectError` would read after each build, taken at
 * once: the next build replaces it.
 */
let coreOnly: FastifyInstance;
let withLookup: FastifyInstance;
let withSample: FastifyInstance;
const published = {
  coreOnly: [] as readonly string[],
  withSample: [] as readonly string[],
};
const apps: FastifyInstance[] = [];
async function appWith(modules: Parameters<typeof buildApp>[0] & object): Promise<FastifyInstance> {
  const app = await buildApp(modules);
  await app.ready();
  apps.push(app);
  return app;
}
// In a hook, whose limit (`hookTimeout`, 60 s) is sized for building
// applications; a case's (15 s) is not.
beforeAll(async () => {
  coreOnly = await appWith({ modules: ["wallet"] });
  published.coreOnly = publishedErrorKeys();
  withLookup = await appWith({ modules: ["wallet", meteredLookupModule] });
  withSample = await appWith({ modules: [sampleModule] });
  published.withSample = publishedErrorKeys();
});
afterAll(async () => {
  for (const app of apps) await app.close();
});

describe("the document of an instance names the keys of the modules it runs", () => {
  it("the core alone publishes the core's list, the very array", () => {
    // Not a sorted copy that happens to be equal: with no module's list to add
    // the committed document is the one it was, byte for byte.
    expect(keysIn(coreOnly)).toBe(ERROR_KEYS);
    expect(FIRST_PARTY_MODULES.flatMap((module) => module.errorKeys)).toEqual([]);
  });

  it("with the module, its keys are in the list, each once and in the list's order", () => {
    const keys = keysIn(withLookup) as string[];
    expect(keys).toEqual(expect.arrayContaining(OWN));
    expect(keys).toHaveLength(ERROR_KEYS.length + OWN.length);
    expect(keys.filter((key) => !OWN.includes(key))).toEqual(ERROR_KEYS);
    expect(keys).toEqual([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    for (const key of OWN) expect(ERROR_KEYS, key).not.toContain(key);
  });

  it("a key two lists carry is published once", () => {
    const twice = { errorKeys: [...OWN, ERROR_KEYS[0]!] };
    expect(errorKeysOf([twice, twice])).toHaveLength(ERROR_KEYS.length + OWN.length);
    expect(errorKeysOf([{ errorKeys: [] }])).toBe(ERROR_KEYS);
  });

  it("a definition keeps the list it was handed, and may not change it", () => {
    const handed = ["probe.one"];
    const unit = defineModule({
      id: "probe_keys",
      label: "P",
      description: "P.",
      errorKeys: handed,
    });
    handed.push("probe.two");
    expect(unit.errorKeys).toEqual(["probe.one"]);
    expect(Object.isFrozen(unit.errorKeys)).toBe(true);
    expect(defineModule({ id: "probe_none", label: "P", description: "P." }).errorKeys).toEqual([]);
  });
});

describe("expectError holds a refusal to the list of the instance that answered", () => {
  it("🔴 accepts a module's own key where the module runs, and refuses it where it does not", async () => {
    const refusal = await withSample.inject({ method: "GET", url: "/sample/probes/nope" });
    expect(refusal.json().error.key).toBe("sample.probe_not_found");

    // What building each instance installed, which is what the helper reads.
    expect(published.withSample).toContain("sample.probe_not_found");
    expect(published.coreOnly).toBe(ERROR_KEYS);

    installPublishedErrorKeys(published.withSample);
    expectError(refusal, 404, "NOT_FOUND");

    // The same answer, held to an instance that does not run the module: the
    // key is in no list it publishes, which is what the helper is for.
    installPublishedErrorKeys(published.coreOnly);
    expect(() => expectError(refusal, 404, "NOT_FOUND")).toThrow(
      /"sample\.probe_not_found" is not in the list of error keys/,
    );
  });
});

describe("every module outside the core hands over the list written beside it", () => {
  const ROOT = process.cwd();
  const DEFINITIONS: Record<string, { errorKeys: readonly string[] }> = {
    "test/fixtures/modules/metered-lookup": meteredLookupModule,
    // Every key of its own is a value filter's refusal, declared (#1419).
    "test/fixtures/modules/probe-filters": probeFilters,
    "test/fixtures/modules/sample": sampleModule,
  };
  // The fixtures' folders. A project's modules (`src/projects/`) are the
  // generator's to hold, and not this test's to know: in a fork they are
  // there, and a list of them here would be a pin on the core's own tree.
  const withList = moduleFolders(ROOT, ["test/fixtures/modules"]).filter((folder) =>
    existsSync(join(ROOT, folder, MODULE_LIST)),
  );

  it("the folders with a list are the ones this test knows", () => {
    // The corpus, so that the loop below cannot pass over nothing.
    expect(withList).toEqual(Object.keys(DEFINITIONS).sort());
  });

  it("the list for the app and the list for a reader carry the same keys, and the definition has them", async () => {
    for (const folder of withList) {
      const source = readFileSync(join(ROOT, folder, MODULE_LIST), "utf8");
      const listed = [...source.matchAll(/"([a-z0-9_]+(?:\.[a-z0-9_]+)+)"/g)].map((m) => m[1]!);
      const read = JSON.parse(readFileSync(join(ROOT, folder, MODULE_LIST_JSON), "utf8")) as {
        keys: { key: string; unit: string }[];
      };
      expect(listed.length, folder).toBeGreaterThan(0);
      expect(
        read.keys.map((row) => row.key),
        folder,
      ).toEqual(listed);
      expect(DEFINITIONS[folder]!.errorKeys, folder).toEqual(listed);
      for (const key of listed) expect(ERROR_KEYS, key).not.toContain(key);
    }
  });
});
