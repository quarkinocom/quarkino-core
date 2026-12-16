import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format, resolveConfig } from "prettier";
import { readSchemaSources } from "../src/data/models/schema-source.js";
import { installProcessComposition } from "../src/modules/composed.js";
import { firstPartyComposition } from "../src/modules/first-party-units.js";
import { modelOwner } from "../src/services/authz/scoped-tables.js";
import { readContract, renderDataContract } from "./data-contract/contract.js";

/**
 * Writes `docs/data-contract.md` from the schema's `/// @contract` annotations
 * (M73 T73.4), and with `--check` fails when the committed page is stale.
 *
 *     npm run gen:data-contract
 *     npm run gen:data-contract:check   # the gate's generators group
 *
 * Refuses an annotation on a model a module owns, naming it: modules reference
 * each other along `dependsOn`, not through the contract (D73.7).
 */
const PAGE = resolve(import.meta.dirname, "../docs/data-contract.md");

async function main(): Promise<void> {
  // A model's owner is read from the models the units declare (M76 D76.4):
  // the tree's, every first-party unit's.
  installProcessComposition(firstPartyComposition());
  const contract = readContract(readSchemaSources(), modelOwner);
  if (contract.refused.length > 0) {
    console.error(
      `\`/// @contract\` on a model a module owns: ${contract.refused.join(", ")}.\n` +
        "The contract is the kernel's; a module's tables are referenced along `dependsOn` (D-004 rule 5).",
    );
    process.exitCode = 1;
    return;
  }
  const next = await format(renderDataContract(contract), {
    ...(await resolveConfig(PAGE)),
    filepath: PAGE,
  });
  if (process.argv.includes("--check")) {
    const current = existsSync(PAGE) ? readFileSync(PAGE, "utf8") : "";
    if (current !== next) {
      console.error("docs/data-contract.md is stale: run `npm run gen:data-contract`.");
      process.exitCode = 1;
      return;
    }
    console.log(`docs/data-contract.md is current (${contract.columns.length} columns).`);
    return;
  }
  writeFileSync(PAGE, next);
  console.log(`docs/data-contract.md written (${contract.columns.length} columns).`);
}

await main();
