import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format, resolveConfig } from "prettier";
import { applyPlaceholderSecrets } from "../test/setup/hermetic-env.js";
import { renderModuleInventory, renderModuleTable, spliceModuleTable } from "./modules/render.js";

/**
 * Writes the module pages from the manifests (M70 T70.2, T70.9), and with
 * `--check` fails when either committed page is stale.
 *
 *     npm run gen:modules
 *     npm run gen:modules:check   # the gate's generators group
 *
 * `docs/modules.md`: only the summary block between the markers is written;
 * the prose around it is the page's own. `docs/modules-inventory.md`: written
 * whole.
 */
const DOC = resolve(import.meta.dirname, "../docs/modules.md");
const INVENTORY = resolve(import.meta.dirname, "../docs/modules-inventory.md");

async function main(): Promise<void> {
  // The manifests import the route plugins, and through them the env schema's
  // consumers; nothing here signs or connects, as in the other generators.
  applyPlaceholderSecrets();
  const { MODULES } = await import("../src/modules/index.js");

  const pretty = async (text: string, file: string) =>
    format(text, { ...(await resolveConfig(file)), filepath: file });
  const current = readFileSync(DOC, "utf8");
  const currentInventory = existsSync(INVENTORY) ? readFileSync(INVENTORY, "utf8") : "";
  const next = await pretty(spliceModuleTable(current, renderModuleTable(MODULES.units)), DOC);
  const nextInventory = await pretty(renderModuleInventory(MODULES.units), INVENTORY);

  if (process.argv.includes("--check")) {
    const stale = [
      ...(next !== current ? ["docs/modules.md"] : []),
      ...(nextInventory !== currentInventory ? ["docs/modules-inventory.md"] : []),
    ];
    if (stale.length > 0) {
      console.error(
        `${stale.join(" and ")} ${stale.length === 1 ? "is" : "are"} out of date — run \`npm run gen:modules\`.`,
      );
      console.error("  A manifest under src/modules/ changed what a module owns.");
      process.exit(1);
    }
    console.log(
      `docs/modules.md and the inventory are up to date (${MODULES.units.length} units).`,
    );
    process.exit(0);
  }
  writeFileSync(DOC, next);
  writeFileSync(INVENTORY, nextInventory);
  console.log(
    `Wrote docs/modules.md and docs/modules-inventory.md (${MODULES.units.length} units).`,
  );
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
