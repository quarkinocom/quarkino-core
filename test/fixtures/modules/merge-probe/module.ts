import { global_, retained } from "../../../../src/data/models/classify.js";
import type { ModelDeclaration } from "../../../../src/data/models/define.js";
import { defineModule } from "../../../../src/modules/define.js";
import { defineAccountMergeStep } from "../../../../src/modules/kernel/public/accounts.js";
import { prisma } from "../../../helpers/db.js";

/**
 * A project's module with two tables that name a person (M81 T81.12): what a
 * merge of two accounts asks of a module that is not the core's.
 *
 * - `fixture_merge_items` is simply the person's. Its declaration says
 *   `merge: "moves"`, and the kernel re-points it.
 * - `fixture_merge_badges` holds one row per person per slot, so it cannot
 *   simply be re-pointed: the module contributes a step, `merge_probe.badges`,
 *   and the survivor's badge wins.
 *
 * Its storage is SQL the test applies, because a fixture's model is not in the
 * schema (`docs/building-a-project.md`, step 3). For the same reason the
 * `moves` declaration is handed to the merge by the test instead of composed:
 * the `models` slot refuses a model the schema does not have.
 *
 * The two hooks are how a test decides the timing and the outcome of a merge
 * from inside it: `entered` and `gate` make a rendezvous in the first step,
 * and `failLast` makes the last step of all throw.
 */
export const mergeProbe: {
  /** Called when a merge reaches the module's first step. */
  entered: (() => void) | null;
  /** Awaited there, before the step writes. */
  gate: Promise<void> | null;
  /** Makes the step that runs after every other throw. */
  failLast: boolean;
  /** How many merges reached the first step. */
  runs: number;
} = { entered: null, gate: null, failLast: false, runs: 0 };

export function resetMergeProbe(): void {
  mergeProbe.entered = null;
  mergeProbe.gate = null;
  mergeProbe.failLast = false;
  mergeProbe.runs = 0;
}

export const MERGE_PROBE_STORAGE = [
  `CREATE TABLE IF NOT EXISTS "fixture_merge_items" (
     "id" TEXT NOT NULL PRIMARY KEY,
     "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
     "label" TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS "fixture_merge_badges" (
     "id" TEXT NOT NULL PRIMARY KEY,
     "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
     "slot" TEXT NOT NULL,
     "label" TEXT NOT NULL,
     UNIQUE ("user_id", "slot")
   )`,
];

export async function applyMergeProbeStorage(): Promise<void> {
  for (const statement of MERGE_PROBE_STORAGE) await prisma.$executeRawUnsafe(statement);
}

export async function clearMergeProbe(): Promise<void> {
  await prisma.$executeRawUnsafe('DELETE FROM "fixture_merge_items"');
  await prisma.$executeRawUnsafe('DELETE FROM "fixture_merge_badges"');
}

/** The declaration of the table that simply moves, as a project writes one. */
export const MERGE_PROBE_ITEM: ModelDeclaration = {
  model: "MergeProbeItem",
  scope: global_("a probe's rows belong to a person, whichever organisation they shop in."),
  personalData: {
    holds: "personal",
    link: { by: "column", via: "userId" },
    export: "none",
    erase: "delete",
    reason: "a fixture's rows: nothing a person could be shown, and nothing worth keeping.",
  },
  retention: retained(),
  merge: "moves",
};

/** The first step of a merge here: the rendezvous, then the badges. */
export const mergeProbeBadges = defineAccountMergeStep({
  key: "merge_probe.badges",
  order: 50,
  async run(tx, { fromUserId, intoUserId }) {
    mergeProbe.runs += 1;
    mergeProbe.entered?.();
    if (mergeProbe.gate) await mergeProbe.gate;
    const moved = await tx.$executeRaw`
      UPDATE "fixture_merge_badges" AS theirs
         SET "user_id" = ${intoUserId}
       WHERE theirs."user_id" = ${fromUserId}
         AND NOT EXISTS (
               SELECT 1 FROM "fixture_merge_badges" AS own
                WHERE own."user_id" = ${intoUserId} AND own."slot" = theirs."slot"
             )`;
    return { badgesMoved: moved };
  },
});

/** The last step of all: after every module's, and after the credentials are destroyed. */
export const mergeProbeLast = defineAccountMergeStep({
  key: "merge_probe.last",
  order: 9500,
  async run() {
    if (mergeProbe.failLast) throw new Error("the probe's last step was told to fail");
  },
});

export const mergeProbeModule = defineModule({
  id: "merge_probe",
  label: "Merge probe",
  description: "Two tables that name a person, and what a merge of two accounts does to each.",
  contributes: {
    accountMergeSteps: [mergeProbeBadges, mergeProbeLast],
  },
});
