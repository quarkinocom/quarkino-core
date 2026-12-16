/**
 * Every stored coupon rule the write-time validation would now refuse (#828,
 * decision §6.5).
 *
 *   npx tsx scripts/audit/coupon-rule-configs.ts [--json]
 *
 * ## Why a report and not a migration
 *
 * An instance may hold a `USAGE_LIMIT {"maxTotal": "5"}` written before the
 * validation existed. Three answers were available:
 *
 *  - **Refuse at read time** — safe, and it switches off a live promotion
 *    without warning. That is a bigger act than the bug: the coupon has been
 *    applying at the wrong terms for weeks and turning it off at midnight is
 *    not obviously the kinder outcome.
 *  - **Rewrite them** — guessing what the operator meant by `"5"`. Every guess
 *    is a silent change to money.
 *  - **Report, and refuse only new writes.** The defect survives in exactly the
 *    rows it already harmed, and an operator gets a list they can act on.
 *
 * The third was taken, and **this script is the migration**. Nothing about a
 * stored rule changes until somebody edits it — at which point the write path
 * refuses the broken shape and they fix it then.
 *
 * It reads three places, because rules live in three: the coupon's own retained
 * column, every rulebook DRAFT, and every rulebook VERSION (including published
 * ones, which is where a live promotion's terms actually are).
 *
 * 🔴 **An empty report is not evidence that there is nothing to report.** This
 * was exercised by planting one broken rule set in each of the three places,
 * running it, and removing them again: all three were named, with the key in
 * each sentence. A report nobody has ever seen find something is a report that
 * says "clean" whether or not it is.
 */
import { prisma } from "../../src/database/prisma.js";
import { validateCouponRules } from "../../src/services/coupon/registry.js";
import "../../src/services/coupon/rules/index.js";
import { installProcessComposition } from "../../src/modules/composed.js";
import { instanceComposition } from "../../src/cli/instance-composition.js";

interface Finding {
  where: string;
  id: string;
  label: string;
  problem: string;
}

async function main(): Promise<void> {
  // What this instance runs, composed as the app composes it: the registries
  // the services read are the modules' (M76 D76.4).
  installProcessComposition(instanceComposition().composition);
  const json = process.argv.includes("--json");
  const findings: Finding[] = [];

  for (const coupon of await prisma.coupon.findMany({
    select: { id: true, code: true, rules: true },
  })) {
    const problem = validateCouponRules(coupon.rules);
    if (problem) {
      findings.push({ where: "coupon.rules", id: coupon.id, label: coupon.code, problem });
    }
  }

  for (const rulebook of await prisma.couponRulebook.findMany({
    select: { id: true, name: true, draftRules: true, publishedVersionId: true },
  })) {
    const problem = validateCouponRules(rulebook.draftRules);
    if (problem) {
      findings.push({
        where: "rulebook.draftRules",
        id: rulebook.id,
        label: rulebook.name,
        problem,
      });
    }
  }

  for (const version of await prisma.couponRulebookVersion.findMany({
    select: { id: true, rulebookId: true, version: true, rules: true },
  })) {
    const problem = validateCouponRules(version.rules);
    if (problem) {
      findings.push({
        // Named apart because this is the one that decides money today: a
        // published version's rules are what a cart is actually evaluated
        // against.
        where: "rulebookVersion.rules",
        id: version.id,
        label: `${version.rulebookId} v${version.version}`,
        problem,
      });
    }
  }

  if (json) {
    process.stdout.write(`${JSON.stringify(findings, null, 2)}\n`);
  } else if (findings.length === 0) {
    process.stdout.write("No stored coupon rule would be refused by the current validation.\n");
  } else {
    process.stdout.write(`${findings.length} stored rule set(s) would now be refused:\n\n`);
    for (const finding of findings) {
      process.stdout.write(`  ${finding.where}  ${finding.label}  (${finding.id})\n`);
      process.stdout.write(`    ${finding.problem}\n`);
    }
    process.stdout.write(
      "\nNothing was changed. Each of these keeps behaving exactly as it does today until\n" +
        "somebody edits it, at which point the write path will refuse the broken shape.\n",
    );
  }
  await prisma.$disconnect();
}

await main();
