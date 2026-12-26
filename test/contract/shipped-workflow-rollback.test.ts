import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Composition } from "../../src/modules/composed.js";
import { CLAIM_TRANSITIONS } from "../../src/services/order/claim/default-process.js";
import { ORDER_TRANSITIONS } from "../../src/services/order/workflow/default-workflow.js";
import { storedKeyProblems } from "../../src/services/order/workflow/stored-keys.js";

/**
 * An instance that upgraded can go back to the last release. The shipped
 * workflows are stored rows, and that release reads them at boot and refuses to
 * start on an effect or an event it does not have (`stored-keys.ts`). rc.4
 * nearly shipped such a row: `post.notify:order.refunded`, which rc.3 does not
 * send.
 *
 * The record is what that release knows, refreshed after each one
 * (docs/releasing.md). An old record only makes this stricter.
 */
interface Released {
  release: string;
  orderEffects: string[];
  claimEffects: string[];
  notificationEvents: string[];
}
const released = JSON.parse(
  readFileSync("test/fixtures/released-workflow-keys.json", "utf8"),
) as Released;

/** The last release, as the boot check asks it. */
const lastRelease = {
  slot: (name: keyof Omit<Released, "release">) => ({
    entries: released[name].map((key) => ({ key, kind: key.split(".")[0] })),
  }),
} as unknown as Composition;

const rows = (
  transitions: readonly {
    key: string;
    guardKeys?: string[];
    preEffectKeys?: string[];
    effectKeys?: string[];
    postEffectKeys?: string[];
  }[],
) =>
  transitions.map((t) => ({
    key: t.key,
    guardKeys: t.guardKeys ?? [],
    preEffectKeys: t.preEffectKeys ?? [],
    effectKeys: t.effectKeys ?? [],
    postEffectKeys: t.postEffectKeys ?? [],
  }));

const WHY =
  `The shipped workflow names what ${released.release} does not have, so that release would not ` +
  "start on a database this one seeded, and an instance could not go back. Do it from the code " +
  "until a release that has it is out and recorded (src/services/order/workflow/post-effects.ts).";

describe("the shipped workflows are ones the last release can start on", () => {
  it("🔴 the order's", () => {
    expect(storedKeyProblems(rows(ORDER_TRANSITIONS), lastRelease, "orderEffects"), WHY).toEqual(
      [],
    );
  });

  it("🔴 the claim's", () => {
    expect(storedKeyProblems(rows(CLAIM_TRANSITIONS), lastRelease, "claimEffects"), WHY).toEqual(
      [],
    );
  });
});
