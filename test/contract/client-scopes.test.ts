import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import { defineClientScope, type ClientScope } from "../../src/services/clients/define.js";
import { declaredClientScope, declaredClientScopes } from "../../src/services/clients/registry.js";
import { sampleClientScope } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `clientScopes` slot's contract (M81 T81.13, D81.11).
 *
 * A scope is what an operator gives an outside service leave to do, so it is
 * held as a capability is: a key that names its owner, words an operator can
 * decide by, and one definition per key. This file is the rules a definition
 * is held to where it is written and where it composes. What a key and a scope
 * reach through a route is `test/endpoint/service/service-clients.test.ts`.
 */

const FIRST_PARTY = [...MODULES.modules];
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const scopeOf = (key: string, changes: Partial<ClientScope> = {}): ClientScope => ({
  key,
  label: "Read probes",
  description: "Read the probe's records.",
  ...changes,
});

describe("what a definition is held to", () => {
  it("accepts the scope every refusal below changes one thing of", () => {
    expect(() => defineClientScope(scopeOf("probe_scopes:read"))).not.toThrow();
  });

  it.each(["read", "probe_scopes.read", "Probe:read", "probe_scopes:read:all", "probe_scopes:"])(
    "refuses a key that is not <unit>:<verb>: %s",
    (key) => {
      expect(() => defineClientScope(scopeOf(key))).toThrow(/<unit>:<verb>/);
    },
  );

  it("refuses a scope with no label, and one with no description", () => {
    expect(() => defineClientScope(scopeOf("probe_scopes:read", { label: " " }))).toThrow(
      /must have a label/,
    );
    expect(() => defineClientScope(scopeOf("probe_scopes:read", { description: "" }))).toThrow(
      /must have a description/,
    );
  });

  it("answers a frozen entry of the three fields and nothing else", () => {
    const scope = defineClientScope({ ...scopeOf("probe_scopes:read"), extra: 1 } as ClientScope);
    expect(Object.keys(scope).sort()).toEqual(["description", "key", "label"]);
    expect(Object.isFrozen(scope)).toBe(true);
  });
});

describe("what the composition refuses", () => {
  const probe = (contributes: Contributions) =>
    defineModule({
      id: "probe_scopes",
      label: "Probe scopes",
      description: "Contributes a client scope, to be refused.",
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

  it("composes a unit's own scope, and the registry answers with it", () => {
    const own = defineClientScope(scopeOf("probe_scopes:read"));
    const composition = compose(probe({ clientScopes: [own] }));
    expect(runInComposition(composition, () => declaredClientScope(own.key))).toBe(own);
    expect(runInComposition(composition, () => declaredClientScopes())).toContain(own);
  });

  it("answers nothing for a scope no composed unit declares", () => {
    const composition = compose();
    expect(
      runInComposition(composition, () => declaredClientScope(sampleClientScope.key)),
    ).toBeUndefined();
  });

  it("the kernel declares one, its public reads (P0-6), and the first-party modules none", () => {
    // `kernel:public_read` grants no route: it only says whose bucket a
    // storefront server's anonymous reads are counted in. Every scope that
    // reaches a route is still a module's to declare.
    expect(
      runInComposition(compose(), () => declaredClientScopes()).map((scope) => scope.key),
    ).toEqual(["kernel:public_read"]);
  });

  it("refuses a scope keyed for another unit", () => {
    expect(refusal(probe({ clientScopes: [defineClientScope(scopeOf("commerce:read"))] }))).toMatch(
      /declares the client scope "commerce:read", which is not keyed for it/,
    );
  });

  it("refuses one key declared by two units, naming both", () => {
    const message = refusal(sampleModule, probe({ clientScopes: [sampleClientScope] }));
    expect(message).toMatch(/sample/);
    expect(message).toMatch(/probe_scopes/);
  });

  it("refuses an entry that was never held to the definition's rules", () => {
    expect(refusal(probe({ clientScopes: [scopeOf("probe_scopes:read", { label: "" })] }))).toMatch(
      /must have a label/,
    );
  });
});
