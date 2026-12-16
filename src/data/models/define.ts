import type { TableScope } from "../../services/authz/scoped-tables.js";
import type { HistoryTargetTypeValue } from "../../services/history/constants.js";
import type { TrackedModelDefinition } from "../../services/history/registry.js";
import type { PersonalDataEntry } from "../../services/privacy/personal-data.js";
import type { RetentionEntry } from "../../services/retention/policy.js";
import type { PurgeJobDefinition } from "../../services/retention/registry.js";
import { isStepDecision, type MergeDecision } from "../../services/account/merge/define.js";

/**
 * What a module owes the core for each table it owns (M72 T72.7): one
 * declaration, every decision in it.
 *
 * A new model incurs a classification in each registry that governs data:
 * who owns a row (`scope`), whether it is about a person and what an export
 * and an erasure do with it (`personalData`), when it may be deleted
 * (`retention`), and, where those decide so, the export section that renders
 * it, the purge job that deletes it and the history that records it. They were
 * nine files a new model owed with nothing in the authoring path asking for
 * them (`MembershipTrial`, M63, classified in none). Here the type asks: the
 * three that every model owes are required, and `defineModel` refuses a
 * declaration whose parts disagree.
 *
 * The kernel's own models stay in the registries' files. Every module's are
 * declared in its tree (`src/modules/<id>/models.ts`) and read by the same
 * registries, **whether or not the module is enabled**: a disabled module's
 * tables still exist and still hold personal data, so disabled means "not
 * serving", never "not governed".
 */
export interface ModelDeclaration {
  /** The Prisma model. */
  readonly model: string;
  /** Which organisation owns its rows (`scoped`, `global_`). `src/services/authz/scoped-tables.ts`. */
  readonly scope: TableScope;
  /** Whether it is data about a person, and what becomes of it. `src/services/privacy/personal-data.ts`. */
  readonly personalData: PersonalDataEntry;
  /** Kept, or deleted on a clock (`retained`, `purgeable`). `src/services/retention/policy.ts`. */
  readonly retention: RetentionEntry;
  /**
   * The export bundle's section for it. Present exactly when `personalData`
   * exports it (`full` or `summary`). `src/services/privacy/export-sections.ts`.
   */
  readonly exportSection?: string;
  /**
   * The job that deletes it. Present exactly when `retention` is purgeable by
   * age. Runs after the kernel's jobs. `src/services/retention/registry.ts`.
   */
  readonly purge?: PurgeJobDefinition;
  /** Its change history, when its changes are recorded. `src/services/history/registry.ts`. */
  readonly history?: TrackedModelDefinition & { readonly type: HistoryTargetTypeValue };
  /**
   * What a merge of two accounts does to the columns of this model that name
   * a user (M81 T81.12): `moves`, `stays`, a `{ step }`, or `not_personal`.
   * Owed by every model that points at a user, and by no other; there is no
   * default. `src/services/account/merge/plan.ts`.
   */
  readonly merge?: MergeDecision;
  /** Why, wherever `merge` is not `moves`. */
  readonly mergeBecause?: string;
  /**
   * The columns `moves` re-points, where they are not the one column
   * `personalData.link` names.
   */
  readonly mergeColumns?: readonly string[];
}

/** A reason shorter than this is a word, and a word is not a reason. */
export const MERGE_REASON_MIN = 30;
const STEP = /^[a-z][a-z0-9_]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9_]*$/;
const COLUMN = /^[a-z][A-Za-z0-9]*$/;

/**
 * Hold one merge decision to itself (M81 T81.12). Whether a model OWES one is
 * the plan's question, which reads the schema; this is what a declaration can
 * be held to alone, and the kernel's own decisions are held to it too.
 */
export function assertMergeDecision(
  name: string,
  decision: {
    readonly merge?: MergeDecision | undefined;
    readonly because?: string | undefined;
    readonly columns?: readonly string[] | undefined;
  },
  personLink: string | null,
): void {
  const { merge, because, columns } = decision;
  if (merge === undefined) {
    if (personLink !== null) {
      throw new Error(
        `${name} names a person (\`${personLink}\`) and does not say what a merge of two ` +
          "accounts does to its rows: `moves`, `stays`, a `{ step }` or `not_personal`. There " +
          "is no default: a row left with an account that no longer exists is lost to its person.",
      );
    }
    if (because !== undefined || columns !== undefined) {
      throw new Error(`${name} gives a merge a reason or columns, and no decision.`);
    }
    return;
  }
  const known =
    merge === "moves" ||
    merge === "stays" ||
    merge === "not_personal" ||
    (isStepDecision(merge) && typeof merge.step === "string" && STEP.test(merge.step));
  if (!known) {
    throw new Error(
      `${name} has the merge decision ${JSON.stringify(merge)}. It is \`moves\`, \`stays\`, ` +
        "`not_personal`, or `{ step }` naming a merge step as `wallet.balances`.",
    );
  }
  if (merge === "moves") {
    if (because !== undefined) {
      throw new Error(`${name} moves in a merge and still carries a reason for not moving.`);
    }
    if (columns === undefined && personLink === null) {
      throw new Error(
        `${name} moves in a merge and names no column to re-point: its personal-data link is ` +
          "not a column, so `mergeColumns` says which.",
      );
    }
    if (columns !== undefined && (columns.length === 0 || columns.some((c) => !COLUMN.test(c)))) {
      throw new Error(`${name}: \`mergeColumns\` lists the fields a merge re-points.`);
    }
    return;
  }
  if (columns !== undefined) {
    throw new Error(`${name} names columns for a merge to re-point, and does not move.`);
  }
  if ((because ?? "").trim().length < MERGE_REASON_MIN) {
    throw new Error(
      `${name} does not move in a merge and does not say why. A row that stays behind without a ` +
        "stated reason is indistinguishable from one nobody thought about.",
    );
  }
}

/** The column a model's personal-data link names an account by, or null. */
export function personLinkColumn(personalData: PersonalDataEntry): string | null {
  if (personalData.holds !== "personal" || personalData.link.by !== "column") return null;
  return personalData.link.via;
}

const MODEL = /^[A-Z][A-Za-z0-9]*$/;

/** Hold a declaration's parts to each other. Registers nothing. */
export function defineModel(declaration: ModelDeclaration): ModelDeclaration {
  const { model, scope, personalData, retention, exportSection, purge, history } = declaration;
  const name = `Model "${String(model)}"`;
  if (typeof model !== "string" || !MODEL.test(model)) {
    throw new Error(`${name}: it is named as the schema names it, in PascalCase.`);
  }
  for (const [field, value] of [
    ["scope", scope],
    ["personalData", personalData],
    ["retention", retention],
  ] as const) {
    if (value === undefined) {
      throw new Error(
        `${name} declares no ${field}. Every model is classified in every registry that ` +
          "governs data; there is no default, because a default is a decision nobody made.",
      );
    }
  }
  if (scope.scope === "instance" && !scope.reason?.trim()) {
    throw new Error(`${name} belongs to the instance and does not say why.`);
  }
  const { scope: kind } = scope as { scope: unknown };
  if (kind !== "instance" && kind !== "organization") {
    throw new Error(`${name} has the scope ${JSON.stringify(kind)}.`);
  }
  const exports = personalData.holds === "personal" && personalData.export !== "none";
  if (exports && !exportSection?.trim()) {
    throw new Error(
      `${name} exports its rows (${personalData.holds === "personal" ? personalData.export : ""}) and names no exportSection: a person's copy of their data would leave it out.`,
    );
  }
  if (!exports && exportSection !== undefined) {
    throw new Error(`${name} names the export section "${exportSection}" but exports nothing.`);
  }
  const byAge = retention.class === "purgeable" && retention.window.by === "age";
  if (byAge && !purge) {
    throw new Error(
      `${name} is purgeable by age and declares no purge job: a window nothing enforces.`,
    );
  }
  if (!byAge && purge) {
    throw new Error(
      `${name} declares the purge job "${purge.key}" but is not purgeable by age: a retained ` +
        "table is never deleted on a clock, and a count-bounded one is capped where it is written.",
    );
  }
  if (purge && purge.model !== model) {
    throw new Error(`${name} declares a purge job for "${purge.model}".`);
  }
  if (history && history.model !== model) {
    throw new Error(`${name} declares the history of "${history.model}".`);
  }
  assertMergeDecision(
    name,
    {
      merge: declaration.merge,
      because: declaration.mergeBecause,
      columns: declaration.mergeColumns,
    },
    personLinkColumn(personalData),
  );
  return Object.freeze({ ...declaration });
}

/** A declaration with the unit that owns the model. */
export interface OwnedModel {
  readonly owner: string;
  readonly declaration: ModelDeclaration;
}
