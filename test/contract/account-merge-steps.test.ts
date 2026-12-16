import { describe, expect, it } from "vitest";
import { runInComposition, type Composition } from "../../src/modules/composed.js";
import { composeUnits } from "../../src/modules/composition.js";
import type { Contributions } from "../../src/modules/contributions.js";
import { defineModule } from "../../src/modules/define.js";
import { MODULES } from "../../src/modules/index.js";
import { selectModules } from "../../src/modules/selection.js";
import type { ModuleDefinition } from "../../src/modules/types.js";
import {
  defineAccountMergeStep,
  type AccountMergeStep,
} from "../../src/services/account/merge/define.js";
import { KERNEL_MERGE_STEPS } from "../../src/services/account/merge/kernel-steps.js";
import { knownMergeSteps } from "../../src/services/account/merge/registry.js";
import { sampleMergeStep } from "../fixtures/modules/sample/contributions.js";
import { sampleModule } from "../fixtures/modules/sample/module.js";

/**
 * The `accountMergeSteps` slot's contract (M81 T81.12).
 *
 * A step is a unit's part of a merge of two accounts: it runs inside the
 * merge's transaction, in an order every instance agrees on. So a key has one
 * owner, names that owner, and a model that hands its rows to a step names
 * one that is contributed. What a merge does is
 * `test/integration/account-merge.test.ts`.
 */

const FIRST_PARTY = [...MODULES.modules];
const compose = (...modules: ModuleDefinition[]): Composition =>
  composeUnits(selectModules([...FIRST_PARTY, ...modules]).units);

const stepOf = (key: string, changes: Partial<AccountMergeStep> = {}): AccountMergeStep => ({
  key,
  order: 700,
  run: () => Promise.resolve(),
  ...changes,
});

describe("what a definition is held to", () => {
  it("accepts the step every refusal below changes one thing of, and freezes it", () => {
    expect(Object.isFrozen(defineAccountMergeStep(stepOf("probe_merge.rows")))).toBe(true);
  });

  it("refuses a key that is not `<unit>.<name>` in lower case", () => {
    for (const key of [
      "",
      "rows",
      "Probe.rows",
      "probe_merge.",
      ".rows",
      "probe_merge.Rows",
      "a.b.c",
    ]) {
      expect(() => defineAccountMergeStep(stepOf(key)), key).toThrow(/its key is/);
    }
  });

  it("refuses an order that is not a whole number from zero, and a step that does nothing", () => {
    for (const order of [-1, 1.5, Number.NaN, "10" as unknown as number]) {
      expect(() => defineAccountMergeStep(stepOf("probe_merge.rows", { order }))).toThrow(
        /`order` is a whole number/,
      );
    }
    expect(() =>
      defineAccountMergeStep(stepOf("probe_merge.rows", { run: undefined as never })),
    ).toThrow(/`run` is what it does/);
  });
});

describe("what composes", () => {
  const probe = (contributes: Contributions, id = "probe_merge") =>
    defineModule({
      id,
      label: "Probe merge",
      description: "Contributes an account merge step, to be composed or refused.",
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
  const keys = (composition: Composition) =>
    runInComposition(composition, () => knownMergeSteps().map((step) => step.key));

  it("composes a unit's step among the kernel's and the modules', lower order first and then by key", () => {
    const early = defineAccountMergeStep(stepOf("probe_merge.early", { order: 5 }));
    const tied = defineAccountMergeStep(stepOf("probe_merge.a_tie", { order: 600 }));
    const order = keys(compose(probe({ accountMergeSteps: [tied, early] })));
    expect(order[0]).toBe("probe_merge.early");
    // `commerce.carts` is 600 too: the tie is settled by key, on every instance alike.
    expect(order.indexOf("commerce.carts")).toBe(order.indexOf("probe_merge.a_tie") - 1);
    // The end of the absorbed account's credentials is the last of the first-party steps.
    expect(order.at(-1)).toBe("kernel.credentials");
  });

  it("the kernel contributes its steps, and a composition without the sample has none of the sample's", () => {
    const composed = keys(compose());
    for (const step of KERNEL_MERGE_STEPS) expect(composed).toContain(step.key);
    expect(composed).not.toContain(sampleMergeStep.key);
    expect(keys(compose(sampleModule))).toContain(sampleMergeStep.key);
  });

  it("a key two modules declare is refused, naming both", () => {
    const message = refusal(sampleModule, probe({ accountMergeSteps: [sampleMergeStep] }));
    expect(message).toMatch(/sample/);
    expect(message).toMatch(/probe_merge/);
    expect(message).toMatch(new RegExp(sampleMergeStep.key.replace(".", "\\.")));
  });

  it("a step keyed for another unit is refused: a module cannot put a step under the wallet's name", () => {
    const message = refusal(
      probe({ accountMergeSteps: [defineAccountMergeStep(stepOf("wallet.sweep"))] }),
    );
    expect(message).toMatch(/"probe_merge" declares the account merge step "wallet\.sweep"/);
  });

  it("refuses an entry that was never held to the definition's rules", () => {
    expect(refusal(probe({ accountMergeSteps: [stepOf("Probe Merge")] }))).toMatch(/its key is/);
  });

  it("🔒 a model that hands its rows to a step nobody contributes stops the composition, naming the step and the model", () => {
    // The wallet's balance is moved by `wallet.balances`. With the wallet's
    // step taken away and its model left, a merge would leave money with an
    // account that no longer exists; the composition is refused instead.
    const units = selectModules(FIRST_PARTY).units.map((unit) =>
      unit.id === "wallet"
        ? { ...unit, contributes: { ...unit.contributes, accountMergeSteps: [] } }
        : unit,
    );
    expect(() => composeUnits(units)).toThrow(
      /No unit contributes the account merge step\(s\) "wallet\.balances" \(named by Wallet\)/,
    );
  });
});
