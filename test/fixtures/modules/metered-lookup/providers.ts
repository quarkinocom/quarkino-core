import {
  defineStrategy,
  defineStrategySlot,
  type Strategy,
} from "../../../../src/services/strategies/define.js";
import { strategyFor } from "../../../../src/services/strategies/registry.js";

/**
 * A slot of the module's own: who answers a lookup.
 *
 * The module sells the call; somebody else's service does the work, and which
 * service is a choice an operator makes. So the module declares a slot, ships
 * the providers it has, and reads the one a setting names. Another module adds
 * a provider by contributing a strategy to this slot: no file here changes.
 */

export interface LookupProvider {
  /** Answer the query, or throw. A throw costs the caller nothing. */
  find(query: string): Promise<string>;
  /**
   * Answer in pieces, as they are produced (step 10b). Optional: a provider
   * without it cannot serve a streamed lookup. It stops yielding when `signal`
   * aborts: the person asked for a stop, or the answer took too long.
   */
  stream?(query: string, signal: AbortSignal): AsyncIterable<string>;
}

export const LOOKUP_PROVIDERS = defineStrategySlot<LookupProvider>({
  id: "metered_lookup.lookup.provider",
  since: "2.0.0",
  contractTest: "test/fixtures/modules/metered-lookup/metered-lookup.test.ts",
  description:
    "Who answers a metered lookup: given the query, it answers a string or throws. The setting metered_lookup_provider names the one in use.",
  defaultKey: "echo",
  implements: (candidate) =>
    typeof candidate === "object" &&
    candidate !== null &&
    typeof (candidate as Partial<LookupProvider>).find === "function",
});

export function defineLookupProvider(
  provider: { key: string; label: string } & LookupProvider,
): Strategy<LookupProvider> {
  const { key, label, ...implementation } = provider;
  return defineStrategy(LOOKUP_PROVIDERS, { key, label, implementation });
}

/** The provider with no network: it answers the query back. Tests and demos use it. */
export const echoProvider = defineLookupProvider({
  key: "echo",
  label: "Echo (no network)",
  find: (query) => Promise.resolve(`echo: ${query}`),
});

/**
 * The provider that answers in pieces, with no network: the query's words, one
 * at a time. What a model's tokens look like to the module that relays them.
 */
export const piecesProvider = defineLookupProvider({
  key: "pieces",
  label: "Pieces (no network)",
  find: (query) => Promise.resolve(`pieces: ${query}`),
  async *stream(query, signal) {
    for (const word of query.split(/\s+/).filter(Boolean)) {
      if (signal.aborted) return;
      yield `${word} `;
      // The turn is given back between two pieces, as a provider's arrive. It
      // is also what keeps a project's copy of this file within the lint its
      // folder is held to (`require-await`, type-checked under src/).
      await Promise.resolve();
    }
  },
});

/** The provider that is always down: what a real one looks like on a bad day. */
export const unreachableProvider = defineLookupProvider({
  key: "unreachable",
  label: "Unreachable (always fails)",
  find: () => Promise.reject(new Error("connect ETIMEDOUT")),
});

/** The provider a key names, where a composed module declares it. */
export function lookupProvider(key: string): LookupProvider | undefined {
  return strategyFor(LOOKUP_PROVIDERS, key);
}
