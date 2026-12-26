import { writeFileSync } from "node:fs";
import { registeredComposition } from "../../src/modules/first-party-units.js";

/**
 * Record what a stored workflow may name in the release just made, for
 * `test/contract/shipped-workflow-rollback.test.ts`. Run on the released commit:
 *
 *   npx tsx scripts/release/stored-workflow-keys.ts 1.0.0-rc.4
 */
const release = process.argv[2];
if (!release || !/^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(release)) {
  console.error("usage: stored-workflow-keys.ts <the version just released>");
  process.exit(3);
}
const composition = registeredComposition();
const keys = (slot: "orderEffects" | "claimEffects" | "notificationEvents") =>
  composition
    .slot<{ key: string }>(slot)
    .entries.map((entry) => entry.key)
    .sort();
writeFileSync(
  "test/fixtures/released-workflow-keys.json",
  `${JSON.stringify(
    {
      release,
      orderEffects: keys("orderEffects"),
      claimEffects: keys("claimEffects"),
      notificationEvents: keys("notificationEvents"),
    },
    null,
    2,
  )}\n`,
);
process.exit(0);
