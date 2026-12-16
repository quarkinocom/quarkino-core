import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  defineIdentityProvider,
  type IdentityProvider,
} from "../../src/services/identity/define.js";
import {
  declaredIdentityProvider,
  declaredIdentityProviders,
} from "../../src/services/identity/registry.js";
import { sampleIdentityProvider } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `identityProviders` slot's contract (M81 T81.11).
 *
 * A provider is the namespace half of `(provider, subject)`, which names one
 * account. So a key has one owner on an instance, and a declaration is held to
 * its rules where it is written and again where it composes. What an identity
 * of a provider does is `test/integration/identity-api.test.ts`.
 */

const FIRST_PARTY = [...MODULES.modules];
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const providerOf = (key: string, changes: Partial<IdentityProvider> = {}): IdentityProvider => ({
  key,
  label: "Probe messenger",
  labelKey: "probe_identities.provider",
  createsAccounts: true,
  ...changes,
});

describe("what a definition is held to", () => {
  it("accepts the provider every refusal below changes one thing of, and freezes it", () => {
    const provider = defineIdentityProvider(providerOf("probe_messenger"));
    expect(Object.isFrozen(provider)).toBe(true);
  });

  it("refuses a key that is not lower-case letters, digits and underscores", () => {
    for (const key of ["", "x", "Telegram", "probe.messenger", "probe-messenger", "9lives"]) {
      expect(() => defineIdentityProvider(providerOf(key)), key).toThrow(/its key is/);
    }
    expect(() => defineIdentityProvider(providerOf("a".repeat(41)))).toThrow(/its key is/);
  });

  it("refuses a provider with no label, no message key for it, or no word on whether it makes accounts", () => {
    expect(() => defineIdentityProvider(providerOf("probe_messenger", { label: " " }))).toThrow(
      /must have a label/,
    );
    expect(() =>
      defineIdentityProvider(providerOf("probe_messenger", { labelKey: "Probe Messenger" })),
    ).toThrow(/`labelKey` is the message key/);
    expect(() =>
      defineIdentityProvider(
        providerOf("probe_messenger", { createsAccounts: undefined as unknown as boolean }),
      ),
    ).toThrow(/`createsAccounts` says/);
    expect(() => defineIdentityProvider(providerOf("probe_messenger", { feature: "" }))).toThrow(
      /`feature` is the key/,
    );
  });
});

describe("what composes", () => {
  const probe = (contributes: Contributions, id = "probe_identities") =>
    defineModule({
      id,
      label: "Probe identities",
      description: "Contributes an identity provider, to be composed or refused.",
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

  it("composes a unit's provider, and the registry answers with it", () => {
    const own = defineIdentityProvider(providerOf("probe_messenger"));
    const composition = compose(probe({ identityProviders: [own] }));
    expect(runInComposition(composition, () => declaredIdentityProvider(own.key))).toBe(own);
    expect(runInComposition(composition, () => declaredIdentityProviders())).toContain(own);
  });

  it("answers nothing for a provider no composed unit declares", () => {
    expect(
      runInComposition(compose(), () => declaredIdentityProvider(sampleIdentityProvider.key)),
    ).toBeUndefined();
  });

  it("AC14: a key two modules declare is refused, naming both", () => {
    const message = refusal(sampleModule, probe({ identityProviders: [sampleIdentityProvider] }));
    expect(message).toMatch(/sample/);
    expect(message).toMatch(/probe_identities/);
    expect(message).toMatch(new RegExp(sampleIdentityProvider.key));
  });

  it("AC14: two modules other than the sample declaring one key are refused the same way", () => {
    const first = probe({ identityProviders: [providerOf("shared_messenger")] }, "probe_one");
    const second = probe({ identityProviders: [providerOf("shared_messenger")] }, "probe_two");
    expect(refusal(first)).toBeNull();
    expect(refusal(first, second)).toMatch(/shared_messenger/);
  });

  it("refuses an entry that was never held to the definition's rules", () => {
    const raw = providerOf("Probe Messenger");
    expect(refusal(probe({ identityProviders: [raw] }))).toMatch(/its key is/);
  });
});
