import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  defineBroadcastAudience,
  type BroadcastAudience,
  type DeclaredBroadcastAudience,
} from "../../src/services/notifications/broadcasts/define.js";
import {
  declaredBroadcastAudience,
  declaredBroadcastAudiences,
} from "../../src/services/notifications/broadcasts/registry.js";
import { sampleBroadcastAudience } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `broadcastAudiences` slot's contract (M81 T81.17).
 *
 * An audience is who an operator writes to, so its key is held as a
 * capability's is: it names its owner, an operator can decide by its words,
 * and there is one definition per key. This file is the rules a definition is
 * held to where it is written and where it composes. What an audience reaches
 * through a broadcast is `test/integration/broadcasts.test.ts`.
 */

const FIRST_PARTY = [...MODULES.modules];
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const audienceOf = (key: string, changes: Partial<BroadcastAudience> = {}): BroadcastAudience => ({
  key,
  label: "Probes",
  description: "Everybody the probe knows.",
  count: () => Promise.resolve(0),
  page: () => Promise.resolve({ userIds: [], cursor: null }),
  ...changes,
});

describe("what a definition is held to", () => {
  it("accepts the audience every refusal below changes one thing of", () => {
    expect(() => defineBroadcastAudience(audienceOf("probe_audiences.everybody"))).not.toThrow();
    expect(() => defineBroadcastAudience(audienceOf("everybody"))).not.toThrow();
  });

  it.each(["Probe.everybody", "probe_audiences:everybody", "probe.a.b", "probe.", ".everybody"])(
    "refuses a key that is neither a bare word nor <unit>.<name>: %s",
    (key) => {
      expect(() => defineBroadcastAudience(audienceOf(key))).toThrow(/<unit>\.<name>/);
    },
  );

  it("refuses an audience with no label, and one with no description", () => {
    expect(() => defineBroadcastAudience(audienceOf("probe_audiences.a", { label: " " }))).toThrow(
      /must have a label/,
    );
    expect(() =>
      defineBroadcastAudience(audienceOf("probe_audiences.a", { description: "" })),
    ).toThrow(/must have a description/);
  });

  it("refuses an audience that cannot be counted, or cannot be paged", () => {
    expect(() =>
      defineBroadcastAudience(audienceOf("probe_audiences.a", { count: undefined as never })),
    ).toThrow(/count\(params\)/);
    expect(() =>
      defineBroadcastAudience(audienceOf("probe_audiences.a", { page: undefined as never })),
    ).toThrow(/page\(params, cursor, limit\)/);
  });

  it("refuses `params` that is not a function", () => {
    expect(() =>
      defineBroadcastAudience(audienceOf("probe_audiences.a", { params: {} as never })),
    ).toThrow(/`params` is a function/);
  });

  it("answers a frozen entry", () => {
    expect(Object.isFrozen(defineBroadcastAudience(audienceOf("probe_audiences.a")))).toBe(true);
  });
});

describe("what the composition refuses", () => {
  const probe = (contributes: Contributions) =>
    defineModule({
      id: "probe_audiences",
      label: "Probe audiences",
      description: "Contributes a broadcast audience, to be refused.",
      dependsOn: [],
      contributes,
    });
  const refusal = (...modules: ModuleDefinition[]): string | null => {
    try {
      compose(...modules);
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  };

  it("composes a unit's own audience, and the registry answers with it", () => {
    const own = defineBroadcastAudience(audienceOf("probe_audiences.everybody"));
    const composition = compose(probe({ broadcastAudiences: [own] }));
    expect(runInComposition(composition, () => declaredBroadcastAudience(own.key))).toBe(own);
    expect(runInComposition(composition, () => declaredBroadcastAudiences())).toContain(own);
  });

  it("answers nothing for an audience no composed unit declares", () => {
    expect(
      runInComposition(compose(), () => declaredBroadcastAudience(sampleBroadcastAudience.key)),
    ).toBeUndefined();
  });

  it("the kernel declares `all_users` and `with_identity`, and the first-party modules none", () => {
    expect(
      runInComposition(compose(), () => declaredBroadcastAudiences().map((entry) => entry.key)),
    ).toEqual(["all_users", "with_identity"]);
  });

  it("refuses a module's audience under a bare word: those are the kernel's", () => {
    expect(
      refusal(probe({ broadcastAudiences: [defineBroadcastAudience(audienceOf("everybody"))] })),
    ).toMatch(/declares the broadcast audience "everybody", which is not keyed for it/);
  });

  it("refuses an audience keyed for another unit", () => {
    expect(
      refusal(
        probe({ broadcastAudiences: [defineBroadcastAudience(audienceOf("commerce.buyers"))] }),
      ),
    ).toMatch(/declares the broadcast audience "commerce.buyers", which is not keyed for it/);
  });

  it("refuses one key declared by two units, naming both", () => {
    const message = refusal(sampleModule, probe({ broadcastAudiences: [sampleBroadcastAudience] }));
    expect(message).toMatch(/sample/);
    expect(message).toMatch(/probe_audiences/);
  });

  it("refuses an entry that was never held to the definition's rules", () => {
    expect(
      refusal(
        probe({
          broadcastAudiences: [
            audienceOf("probe_audiences.a", { label: "" }) as DeclaredBroadcastAudience,
          ],
        }),
      ),
    ).toMatch(/must have a label/);
  });
});
