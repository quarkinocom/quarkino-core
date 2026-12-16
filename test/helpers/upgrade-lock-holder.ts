import { takeUpgradeLock } from "../../src/cli/upgrade.js";
import { prisma } from "../../src/database/prisma.js";

/**
 * A `quarkino upgrade` stood still (M74 T74.8 AC1, AC9): it takes the upgrade
 * lock on `DATABASE_URL`, writes its `RUNNING` row, says `holding`, and waits
 * to be killed. Run as a process of its own, because a lock held in the test's
 * own process would not die with a SIGKILL the test survives.
 */
const lock = await takeUpgradeLock(process.env.DATABASE_URL!);
if (lock === "held") {
  process.stdout.write("held by another\n");
  process.exit(3);
}
await prisma.instanceUpgrade.create({
  data: { fromVersion: "9.8.6", toVersion: "9.8.7", startedAt: new Date() },
});
await prisma.$disconnect();
process.stdout.write("holding\n");
setInterval(() => {}, 60_000);
