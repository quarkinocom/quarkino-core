import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { licenceFindings, type Lockfile } from "./lib.js";
import { REVIEWED } from "./policy.js";

/**
 * `npm run licences:check` — the gate step #749 asked for.
 *
 * Reads `package-lock.json`, walks what `dependencies` reach, and fails naming
 * each shipped package whose licence is not plainly permissive and not reviewed
 * in `policy.ts` — with the chain from the root that ships it. Licence files are
 * read from `node_modules`, so run it after `npm ci`; a package that is not
 * installed here (an optional binary for another platform) is judged by its
 * manifest alone.
 */
const LICENCE_FILE = /^(?:licen[cs]e|copying)(?:[-.].*)?$/i;

function readLicenceFile(path: string): string | null {
  if (!existsSync(path)) return null;
  const file = readdirSync(path).find((entry) => LICENCE_FILE.test(entry));
  if (!file) return null;
  try {
    return readFileSync(join(path, file), "utf8");
  } catch {
    return null;
  }
}

const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as Lockfile;
const { findings, checked } = licenceFindings(lock, REVIEWED, readLicenceFile);

if (findings.length === 0) {
  console.log(
    `licences: ${checked} shipped packages, every one permissive or reviewed ` +
      `(${Object.keys(REVIEWED).length} reviews in scripts/licences/policy.ts).`,
  );
  process.exit(0);
}
console.error(
  `licences: ${findings.length} finding(s) across ${checked} shipped packages. An instance is ` +
    "DISTRIBUTED, so a copyleft licence on anything shipped attaches to us — see " +
    "docs/dependency-licensing.md.\n",
);
for (const finding of findings) console.error(`  ${finding.message}`);
process.exit(1);
