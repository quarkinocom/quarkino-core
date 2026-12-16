/**
 * How the leakage matrix builds a row of a scoped table (M72 T72.7).
 *
 * Every unit that owns an organisation-scoped table brings a kit: one factory
 * per table, keyed by the model's name. The matrix reads the kernel's and every
 * first-party module's, composed or not, because a module that is off still
 * has its tables and still holds tenants' rows. `factoryGaps` is the rule, a
 * pure function so a fixture module is held to it without a table.
 *
 * Nothing here touches the database: the kits do, and only when called.
 */

export type Side = "A" | "B";

/** The rows each organisation is seeded with before a case, for a factory that needs a parent. */
export interface LeakageParents {
  readonly contentTypeId: string;
  readonly userId: string;
  readonly formId: string;
  readonly entryId: string;
  readonly uploadPolicyId: string;
}

/** One row of one scoped table, in `organizationId`. */
export type RowFactory = (
  organizationId: string,
  side: Side,
  parents: LeakageParents,
) => Promise<unknown>;

/** A unit's factories, keyed by model. */
export type RowFactoryKit = Readonly<Record<string, RowFactory>>;

export const uid = () => Math.random().toString(36).slice(2, 10);

/** A scoped table, and the unit that owns it. */
export interface ScopedModel {
  readonly model: string;
  readonly owner: string;
}

/**
 * What the matrix cannot build, or builds for the wrong owner.
 *
 * - A scoped model whose owner's kit has no factory: the matrix would skip it,
 *   and the one it skips is the one that leaks.
 * - A factory in another unit's kit: it would move when the owner does not.
 * - A factory for a model that is not scoped (any more): it would assert a
 *   narrowing the model does not have.
 */
export function factoryGaps(
  scoped: readonly ScopedModel[],
  kits: Readonly<Record<string, RowFactoryKit>>,
): string[] {
  const problems: string[] = [];
  const owners = new Map(scoped.map(({ model, owner }) => [model, owner]));
  for (const { model, owner } of scoped) {
    if (!Object.hasOwn(kits[owner] ?? {}, model)) {
      const elsewhere = Object.keys(kits).filter((unit) => Object.hasOwn(kits[unit]!, model));
      problems.push(
        elsewhere.length
          ? `${model} (${owner}) is organisation-scoped and its factory is in the kit of ` +
              `${elsewhere.join(", ")}, not its owner's.`
          : `${model} (${owner}) is organisation-scoped and the matrix cannot build one: add a ` +
              `factory to ${owner}'s kit.`,
      );
    }
  }
  for (const [unit, kit] of Object.entries(kits)) {
    for (const model of Object.keys(kit)) {
      if (!owners.has(model)) {
        problems.push(`${model} has a factory in ${unit}'s kit and is not organisation-scoped.`);
      }
    }
  }
  return problems;
}

/** Every kit's factories as one map; `factoryGaps` has refused a model in two. */
export function allFactories(kits: Readonly<Record<string, RowFactoryKit>>): RowFactoryKit {
  return Object.assign({}, ...Object.values(kits)) as RowFactoryKit;
}
