import { resolveMessage } from "../../../i18n/message-catalog.js";
import {
  findPackInstall,
  listPackInstalls,
} from "../../../repositories/geo/division-pack.repository.js";
import { defineRecordSpec, defineStepKind, fieldsOf } from "../../../recipes/define.js";
import { RecipeStepError } from "../../../recipes/refs.js";
import { installDivisionPackNow, uninstallDivisionPackNow } from "./division-pack.service.js";
import { divisionPacks, findDivisionPack, packsRequiring } from "./registry.js";

/**
 * The kernel's `divisionPack` kind: a division pack the image carries,
 * installed by a recipe (the division packs proposal, §5.4), and how removing
 * the recipe takes it back.
 *
 * A recipe applies synchronously, under its own lock, so the step installs the
 * pack in this process through the path `quarkino division-pack install` takes,
 * with the API's refusals: a pack that requires another is refused unless that
 * one is installed, which an earlier step, or a recipe this one requires, does.
 * The planner reads every step before any applies, so that refusal comes when
 * the step runs; `names` lets a drafted recipe be held to it before.
 *
 * Its row is the pack's install row, keyed by the pack: a pack installed before
 * the recipe ran is somebody else's, and plans as a conflict unless the step
 * says to skip it, as the first-party recipes do. Removing the recipe then
 * leaves it installed.
 */

export interface DivisionPackData {
  key: string;
}

/** The refusals' words are the catalogue's, in the baseline language, as the engine's are. */
const say = (key: string, params?: Record<string, string | number>) =>
  resolveMessage(key, "en", { params });

const MODEL = "DivisionPackInstall";

/** Installed: a version was written in full, whatever the last job did since. */
const isInstalled = (install: { version: string | null } | null | undefined) =>
  install !== null && install !== undefined && install.version !== null;

const isBusy = (install: { status: string } | null) =>
  install?.status === "INSTALLING" || install?.status === "UNINSTALLING";

export const divisionPackKind = defineStepKind<DivisionPackData>({
  kind: "divisionPack",
  schema: {
    description:
      "Installs a division pack the image carries (places below a country's provinces), by its key. A pack that requires another needs that one installed, by an earlier step or a required recipe.",
    type: "object",
    required: ["key"],
    additionalProperties: false,
    properties: {
      key: {
        description: "The pack's key, as `quarkino division-pack list` shows it.",
        type: "string",
        pattern: "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$",
        maxLength: 60,
      },
    },
  },
  fields: fieldsOf<DivisionPackData>()(["key"]),
  creates: [MODEL],
  changes: [],
  async find({ key }) {
    if (!findDivisionPack(key)) {
      throw new RecipeStepError(
        say("division_packs.recipe.unknown", {
          key,
          packs: [...divisionPacks().keys()].join(", "),
        }),
      );
    }
    const install = await findPackInstall(key);
    if (isBusy(install)) throw new RecipeStepError(say("division_packs.busy"));
    return isInstalled(install) ? { model: MODEL, id: key } : null;
  },
  async apply({ key }, context) {
    // One transaction writes the places, so a refusal or a failure wrote none,
    // and the row is reported once it holds an installed version.
    await installDivisionPackNow(key, null);
    context.created(MODEL, key);
  },
  names: {
    spaces: { divisionPack: "a division pack this image carries, by its key, once installed" },
    async existing() {
      const installs = await listPackInstalls();
      return [...installs.values()]
        .filter((install) => isInstalled(install))
        .map((install) => ({ space: "divisionPack", key: install.key }));
    },
    provides: ({ key }) => [{ space: "divisionPack", key }],
    refers: ({ key }) =>
      (findDivisionPack(key)?.requires ?? []).map((required) => ({
        space: "divisionPack",
        key: required,
      })),
  },
});

/** How removing a recipe reads back and takes back the pack it installed. */
export const divisionPackRecord = defineRecordSpec({
  model: MODEL,
  // Whether it is installed, not which version: an upgrade that updates the
  // pack leaves it the recipe's.
  snapshot: async (key) => {
    const install = await findPackInstall(key);
    return install ? { key: install.key, installed: isInstalled(install) } : null;
  },
  // A pack whose places sit under this one's, installed and not this recipe's to take back.
  dependents: async (key, removal) => {
    const installs = await listPackInstalls();
    const dependants = packsRequiring(key)
      .map((pack) => pack.key)
      .filter((dependant) => installs.has(dependant) && !removal.ours.has(`${MODEL}:${dependant}`));
    return dependants.length > 0
      ? say("division_packs.required_by", { packs: dependants.join(", ") })
      : null;
  },
  remove: async (key) => {
    await uninstallDivisionPackNow(key, null);
  },
});
