import { composedEntries } from "../../modules/composed.js";
import type { SlotName } from "../../modules/contributions.js";
/**
 * The effect registry, once, for every workflow that needs one (M40 T40.1a).
 *
 * ## Why this exists
 *
 * M29 T29.13 built a registry for the ORDER workflow, and it is the right
 * design: a transition names its work by key, the registry is the only source
 * of those handlers, and data therefore selects behaviour from a closed set and
 * can never describe it. That is the security property that makes an editable
 * workflow safe.
 *
 * M40 needs the same thing for a RETURN. The one thing it must not do is build
 * a second engine — that is the architectural mistake #72 names explicitly. So
 * the registry is factored out here and instantiated twice, over two different
 * context types. Same key grammar, same validation, same closed set; two
 * vocabularies of handler, because a handler that runs on an order and one that
 * runs on a claim genuinely take different arguments.
 *
 * What is NOT generic is the domain: the order registry's handlers take an
 * order, the claim registry's take a claim, and the type parameter is what
 * keeps a claim effect from being wired onto an order transition by a typo.
 */

/**
 * When a handler runs, relative to the state-change transaction.
 *
 *  - `guard` — before anything. Read-only; may refuse with a reason (422).
 *  - `pre` — before the transaction, for a call to the OUTSIDE WORLD that must
 *    succeed first and cannot be rolled back (a provider refund). Throwing
 *    aborts the transition with nothing written.
 *  - `effect` — inside the transaction, alongside the state change.
 *  - `post` — after commit. A failure is logged, never rolled back.
 */
export type EffectKind = "guard" | "pre" | "effect" | "post";

export interface GuardOutcome {
  ok: boolean;
  /** i18n catalog key for the refusal; the error layer localizes it. */
  reasonKey?: string;
  reasonParams?: Record<string, string | number>;
}

export interface EffectDefinition<Context> {
  key: string;
  kind: EffectKind;
  description: string;
  /** Guards return an outcome; the other kinds return nothing. */
  run(ctx: Context, arg?: string): Promise<GuardOutcome | void>;
}

/** What one domain's registry offers. */
export interface EffectRegistry<Context> {
  get(reference: string): EffectDefinition<Context> | undefined;
  list(kind?: EffectKind): EffectDefinition<Context>[];
  invalidKeys(references: string[], expected: EffectKind): string[];
  /**
   * `invalidKeys` against every effect the code defines, composed here or not:
   * for a check of the code's own shipped graph, which must not depend on the
   * modules running where it is read (M72 T72.3).
   */
  invalidDefinedKeys(references: string[], expected: EffectKind): string[];
  /**
   * The same question, answered in two parts (#700).
   *
   * A key that names nothing and a key whose handler is real but of the wrong
   * kind are different mistakes with different fixes — one is a typo, the other
   * is a line in the wrong list — and reporting them in one array told an owner
   * neither. `pre.refund_payment` in `effectKeys` is not unknown; it is two
   * fields away from where it belongs, and the message can say so.
   */
  classifyKeys(
    references: string[],
    expected: EffectKind,
  ): { unknown: string[]; misplaced: { reference: string; actual: EffectKind }[] };
  /**
   * Test seam: define an effect that every composition answers with as well.
   * A test's own effect belongs to no module, so no composition contributes it.
   */
  defineForTest(definition: EffectDefinition<Context>): EffectDefinition<Context>;
}

const KEY_RE = /^(guard|pre|effect|post)\.[a-z][a-z0-9_]*$/;

/**
 * Split `key:argument` into its parts (the argument is optional).
 *
 * Parameterised keys are what keep one notification handler serving every event
 * instead of one registry entry per email: `post.notify:order.shipped` resolves
 * `post.notify` and hands it `order.shipped`.
 */
export function parseEffectKey(reference: string): { key: string; arg?: string } {
  const separator = reference.indexOf(":");
  if (separator === -1) return { key: reference };
  return { key: reference.slice(0, separator), arg: reference.slice(separator + 1) };
}

/** A fresh registry over one domain's context type. */
/**
 * The rules one effect definition must satisfy, with nothing registered: what
 * the composition checks each contributed effect against (M72 T72.3).
 */
export function assertEffectDefinition<Context>(
  domain: string,
  definition: EffectDefinition<Context>,
): EffectDefinition<Context> {
  if (!KEY_RE.test(definition.key)) {
    throw new Error(
      `Invalid ${domain} effect key "${definition.key}" — expected <kind>.<snake_case>, kind one of guard|pre|effect|post.`,
    );
  }
  if (!definition.key.startsWith(`${definition.kind}.`)) {
    throw new Error(
      `${domain} effect "${definition.key}" declares kind "${definition.kind}" but its key says otherwise.`,
    );
  }
  return definition;
}

/**
 * A registry of effects over one slot. `all` is every effect the code defines,
 * which is what answers where nothing was composed; where a composition exists
 * (M72 T72.3), a lookup reads the effects composed there instead, so a
 * module's own handlers are there only while it is enabled.
 *
 * Nothing registers an effect by being imported (M72 T72.4): each domain's
 * effects file exports its list, and `all` is read on first use rather than at
 * load, because the handlers import the services that run a transition.
 */
export function createEffectRegistry<Context>(
  domain: string,
  slot: SlotName,
  all: () => readonly EffectDefinition<Context>[],
): EffectRegistry<Context> {
  let core:
    | { list: readonly EffectDefinition<Context>[]; map: Map<string, EffectDefinition<Context>> }
    | undefined;
  const defined = () => {
    if (!core) {
      const list = all();
      const map = new Map<string, EffectDefinition<Context>>();
      for (const definition of list) {
        assertEffectDefinition(domain, definition);
        if (map.has(definition.key)) {
          throw new Error(`Duplicate ${domain} effect key registered: "${definition.key}"`);
        }
        map.set(definition.key, definition);
      }
      core = { list, map };
    }
    return core;
  };
  const byComposed = new WeakMap<readonly unknown[], Map<string, EffectDefinition<Context>>>();
  const forTests = new Map<string, EffectDefinition<Context>>();
  const composedHere = (): ReadonlyMap<string, EffectDefinition<Context>> => {
    const { list, map: every } = defined();
    const composed = composedEntries<EffectDefinition<Context>>(slot, list);
    if (composed === list) return every;
    let map = byComposed.get(composed);
    if (!map) {
      map = new Map(composed.map((effect) => [effect.key, effect]));
      byComposed.set(composed, map);
    }
    return map;
  };
  const current = (): ReadonlyMap<string, EffectDefinition<Context>> => {
    const here = composedHere();
    return forTests.size === 0 ? here : new Map([...here, ...forTests]);
  };
  const definedHere = (key: string) => forTests.get(key) ?? defined().map.get(key);

  return {
    get(reference) {
      return current().get(parseEffectKey(reference).key);
    },

    /** Every registered handler, optionally of one kind — the admin's picker. */
    list(kind) {
      const all = [...current().values()];
      return (kind ? all.filter((effect) => effect.kind === kind) : all).sort((a, b) =>
        a.key.localeCompare(b.key),
      );
    },

    /**
     * The keys in `references` that name nothing, and the ones whose handler is
     * of the wrong kind for the slot they were put in. Both are configuration
     * errors the admin write path refuses — a transition must never fail halfway
     * through because a key was a typo.
     */
    invalidDefinedKeys(references, expected) {
      return references.filter((reference) => {
        const effect = definedHere(parseEffectKey(reference).key);
        return effect === undefined || effect.kind !== expected;
      });
    },

    invalidKeys(references, expected) {
      const { unknown, misplaced } = this.classifyKeys(references, expected);
      return [...unknown, ...misplaced.map((entry) => entry.reference)];
    },

    classifyKeys(references, expected) {
      const unknown: string[] = [];
      const misplaced: { reference: string; actual: EffectKind }[] = [];
      for (const reference of references) {
        const effect = this.get(reference);
        if (effect === undefined) unknown.push(reference);
        else if (effect.kind !== expected) misplaced.push({ reference, actual: effect.kind });
      }
      return { unknown, misplaced };
    },

    defineForTest(definition) {
      assertEffectDefinition(domain, definition);
      if (definedHere(definition.key)) {
        throw new Error(`Duplicate ${domain} effect key registered: "${definition.key}"`);
      }
      forTests.set(definition.key, definition);
      return definition;
    },
  };
}
