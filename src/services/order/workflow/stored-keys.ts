import { prisma } from "../../../database/prisma.js";
import type { Composition } from "../../../modules/composed.js";
import type { SlotName } from "../../../modules/contributions.js";
import {
  parseEffectKey,
  type EffectDefinition,
  type EffectKind,
} from "../../workflow/effect-registry.js";

/**
 * The effect keys a workflow's stored transitions name, held to what this
 * composition has (M72 T72.3 AC4).
 *
 * A transition naming a guard or an effect nobody registered fails the first
 * order that takes it, with a 500 (`MisconfigurationError`), in front of a
 * customer. Checked where the workflow's module runs, before the app serves
 * and before the worker starts a job, it fails the boot instead, naming every
 * transition and key at once. A `post.notify` names an event after its colon,
 * and an event this instance does not send is the same mistake: `notify()`
 * would drop it with a warning nobody reads.
 *
 * The rows are the module's reference data (M71), and an operator edits the
 * order workflow; the admin write path refuses an unknown key already
 * (`workflow-admin.service.ts`), so what this catches is the composition
 * changing under stored rows: a module that provided an effect, disabled.
 */

interface StoredTransition {
  key: string;
  guardKeys: string[];
  preEffectKeys: string[];
  effectKeys: string[];
  postEffectKeys: string[];
}

const COLUMNS: readonly [keyof Omit<StoredTransition, "key">, EffectKind][] = [
  ["guardKeys", "guard"],
  ["preEffectKeys", "pre"],
  ["effectKeys", "effect"],
  ["postEffectKeys", "post"],
];

/** The effects that send a notification, and so name an event after the colon. */
const NOTIFYING = new Set(["post.notify", "post.notify_ops"]);

/** One thing the boot would refuse in a stored transition. */
export interface StoredKeyFinding {
  transition: string;
  /** The column the reference sits in. */
  column: keyof Omit<StoredTransition, "key">;
  reference: string;
  /** `unknown`: nothing registered; `wrong_kind`: real, in another list; `unknown_event`: a notify naming an event nobody sends. */
  problem: "unknown" | "wrong_kind" | "unknown_event";
  /** The kind the column holds. */
  kind: EffectKind;
  /** The kind the key really is, for `wrong_kind`. */
  actual?: EffectKind;
  /** The registry key, and its argument after the colon. */
  key: string;
  arg?: string;
}

/** Every problem in these transitions, structured: the boot check and the admin save both read this. */
export function storedKeyFindings(
  transitions: readonly StoredTransition[],
  composition: Composition,
  slot: SlotName,
): StoredKeyFinding[] {
  const effects = new Map(
    composition
      .slot<EffectDefinition<unknown>>(slot)
      .entries.map((effect) => [effect.key, effect] as const),
  );
  const events = new Set(
    composition.slot<{ key: string }>("notificationEvents").entries.map((event) => event.key),
  );
  const findings: StoredKeyFinding[] = [];
  for (const transition of transitions) {
    for (const [column, kind] of COLUMNS) {
      for (const reference of transition[column]) {
        const { key, arg } = parseEffectKey(reference);
        const effect = effects.get(key);
        const base = { transition: transition.key, column, reference, kind, key, arg };
        if (!effect) {
          findings.push({ ...base, problem: "unknown" });
        } else if (effect.kind !== kind) {
          findings.push({ ...base, problem: "wrong_kind", actual: effect.kind });
        } else if (NOTIFYING.has(key) && arg !== undefined && !events.has(arg)) {
          findings.push({ ...base, problem: "unknown_event" });
        }
      }
    }
  }
  return findings;
}

/** Every problem in these transitions, as `<transition>: <reference> (<why>)`. */
export function storedKeyProblems(
  transitions: readonly StoredTransition[],
  composition: Composition,
  slot: SlotName,
): string[] {
  return storedKeyFindings(transitions, composition, slot).map((finding) => {
    const head = `${finding.transition}: ${finding.reference}`;
    if (finding.problem === "unknown") {
      return `${head} (no ${finding.kind} "${finding.key}" is registered here)`;
    }
    if (finding.problem === "wrong_kind") {
      return `${head} (a ${finding.actual}, listed as a ${finding.kind})`;
    }
    return `${head} (no event "${finding.arg}" is sent here)`;
  });
}

const SELECT = {
  key: true,
  guardKeys: true,
  preEffectKeys: true,
  effectKeys: true,
  postEffectKeys: true,
} as const;

/**
 * Refuse the boot when the stored order or claim workflow names an effect, or
 * a notified event, this composition does not hold. Commerce's `verify`.
 */
export async function assertStoredWorkflowKeys(composition: Composition): Promise<void> {
  const [orders, claims] = await Promise.all([
    prisma.orderTransition.findMany({ select: SELECT, orderBy: { key: "asc" } }),
    prisma.claimTransition.findMany({ select: SELECT, orderBy: { key: "asc" } }),
  ]);
  const problems = [
    ...storedKeyProblems(orders, composition, "orderEffects").map((p) => `order ${p}`),
    ...storedKeyProblems(claims, composition, "claimEffects").map((p) => `claim ${p}`),
  ];
  if (problems.length > 0) {
    throw new Error(
      `The stored workflow names what this instance does not have:\n  ${problems.join("\n  ")}\n` +
        "Enable the module that provides each, or change the transition " +
        "(PUT /admin/order-workflow/transitions/{key}).",
    );
  }
}
