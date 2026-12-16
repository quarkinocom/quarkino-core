import {
  assertMergeDecision,
  personLinkColumn,
  type OwnedModel,
} from "../../../data/models/define.js";
import { fromKnownModels } from "../../../data/models/known.js";
import { readSchemaSources } from "../../../data/models/schema-source.js";
import { KERNEL_PERSONAL_DATA } from "../../privacy/personal-data.js";
import { isStepDecision, type MergeDecision } from "./define.js";
import { KERNEL_MERGE } from "./kernel-models.js";

/**
 * What a merge does to every model that names a user, as one plan (M81
 * T81.12): the kernel's decisions and every known unit's, held to the schema.
 *
 * The population is not a list anybody keeps. It is derived, where the plan
 * is built, from two things the system already has: the schema's foreign keys
 * to `User`, and the personal-data map's "this model is linked to a person by
 * this column" (the map an erasure walks, which a test holds to the schema).
 * A model in either with no decision stops the boot, naming every such model
 * at once; a model added next month cannot be left out by being forgotten.
 *
 * Columns that name a user with no foreign key and no personal-data link (an
 * operator's id on a row that is somebody else's) are beyond what the boot can
 * see. `test/unit/account-merge-decisions.test.ts` finds those by name, and
 * holds the plan to them in both directions.
 */

export interface PlannedModel {
  readonly model: string;
  /** `kernel`, or the unit that declares the model. */
  readonly owner: string;
  readonly merge: MergeDecision;
  readonly because?: string;
  /** For `moves`: the fields re-pointed at the surviving account. */
  readonly columns: readonly string[];
}

export interface MergePlan {
  /** Every decision, by model. */
  readonly decisions: ReadonlyMap<string, PlannedModel>;
  /** The models the kernel re-points itself, in the order they are written. */
  readonly moves: readonly PlannedModel[];
  /** Every step key a decision names, with the models that name it. */
  readonly stepKeys: ReadonlyMap<string, readonly string[]>;
}

export interface UserKey {
  readonly model: string;
  /** The scalar field holding the key. */
  readonly column: string;
}

/**
 * Every foreign key to `User` the schema declares: each relation field whose
 * type is `User` and which names its holding column. `User`'s own are
 * included; the back-relations on `User` name no column and are not keys.
 */
export function userKeysInSchema(source: string): UserKey[] {
  const keys: UserKey[] = [];
  for (const [, model, body] of source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    for (const line of body!.split("\n")) {
      const field = /^\s+\w+\s+User\??\s+(.*)$/.exec(line);
      if (!field) continue;
      const columns = /@relation\([^)]*\bfields:\s*\[([^\]]+)\]/.exec(field[1]!);
      if (!columns) continue;
      for (const column of columns[1]!.split(",")) {
        keys.push({ model: model!, column: column.trim() });
      }
    }
  }
  return keys;
}

let schemaKeys: readonly UserKey[] | undefined;
/** Read once per process: the schema does not change under a running one. */
function userKeys(): readonly UserKey[] {
  schemaKeys ??= Object.freeze(userKeysInSchema(readSchemaSources()));
  return schemaKeys;
}

/**
 * Build the plan from the kernel's decisions and `owned`, or refuse naming
 * EVERY model at fault. `keys` is a parameter so a test can hold a fixture's
 * model, which the schema does not have, to the same rule.
 */
export function buildMergePlan(
  owned: readonly OwnedModel[],
  keys: readonly UserKey[] = userKeys(),
): MergePlan {
  const problems: string[] = [];
  const decisions = new Map<string, PlannedModel>();

  const add = (
    model: string,
    owner: string,
    decision: {
      merge?: MergeDecision | undefined;
      because?: string | undefined;
      columns?: readonly string[] | undefined;
    },
    link: string | null,
  ) => {
    try {
      assertMergeDecision(`Model "${model}"`, decision, link);
    } catch (error) {
      problems.push((error as Error).message);
      return;
    }
    if (decision.merge === undefined) return;
    const first = decisions.get(model);
    if (first) {
      problems.push(
        `"${model}" is given a merge decision by "${first.owner}" and by "${owner}". A model ` +
          "has one owner, and the owner decides.",
      );
      return;
    }
    decisions.set(
      model,
      Object.freeze({
        model,
        owner,
        merge: decision.merge,
        ...(decision.because !== undefined ? { because: decision.because } : {}),
        columns: Object.freeze(
          decision.merge === "moves" ? [...(decision.columns ?? (link ? [link] : []))] : [],
        ),
      }),
    );
  };

  const declared = new Set(owned.map(({ declaration }) => declaration.model));
  for (const [model, entry] of Object.entries(KERNEL_PERSONAL_DATA)) {
    add(model, "kernel", KERNEL_MERGE[model] ?? {}, personLinkColumn(entry));
  }
  for (const [model, decision] of Object.entries(KERNEL_MERGE)) {
    // A kernel decision for a model the kernel's personal-data map does not
    // hold: a module's model decided in the wrong place, or a model that is gone.
    if (!Object.hasOwn(KERNEL_PERSONAL_DATA, model)) {
      if (declared.has(model)) {
        problems.push(`"${model}" is a module's model, and the kernel decides its merge.`);
      } else {
        add(model, "kernel", decision, null);
      }
    }
  }
  for (const { owner, declaration } of owned) {
    add(
      declaration.model,
      owner,
      {
        merge: declaration.merge,
        because: declaration.mergeBecause,
        columns: declaration.mergeColumns,
      },
      personLinkColumn(declaration.personalData),
    );
  }

  // The schema's half: a foreign key to `User` is a link whatever the
  // personal-data map says of the model.
  //
  // Only for a model some unit here owns. A composition that knows fewer
  // units than the schema has tables for (a test's, with the kernel and one
  // fixture) cannot decide for a model none of its units declares, and that
  // model's missing owner is the registries' own finding, not this one's.
  const undecided = new Map<string, string[]>();
  for (const key of keys) {
    if (decisions.has(key.model)) continue;
    if (!declared.has(key.model) && !Object.hasOwn(KERNEL_PERSONAL_DATA, key.model)) continue;
    undecided.set(key.model, [...(undecided.get(key.model) ?? []), key.column]);
  }
  for (const [model, columns] of undecided) {
    const already = problems.some((problem) => problem.startsWith(`Model "${model}" names`));
    if (already) continue;
    problems.push(
      `Model "${model}" points at a user (\`${columns.join("`, `")}\`) and does not say what a ` +
        "merge of two accounts does to its rows: `moves`, `stays`, a `{ step }` or `not_personal`.",
    );
  }

  if (problems.length > 0) {
    throw new Error(
      `${problems.length} model(s) are not decided for a merge of two accounts (M81 T81.12):\n  ` +
        problems.sort().join("\n  "),
    );
  }

  const stepKeys = new Map<string, string[]>();
  for (const planned of decisions.values()) {
    if (!isStepDecision(planned.merge)) continue;
    stepKeys.set(planned.merge.step, [...(stepKeys.get(planned.merge.step) ?? []), planned.model]);
  }
  return Object.freeze({
    decisions,
    // By name, so two runs of a merge write in one order whatever order the
    // units were composed in.
    moves: Object.freeze(
      [...decisions.values()]
        .filter((planned) => planned.merge === "moves")
        .sort((a, b) => a.model.localeCompare(b.model)),
    ),
    stepKeys,
  });
}

/** The plan of the units this process knows, built once per list of their models. */
export const mergePlan = fromKnownModels(buildMergePlan);
