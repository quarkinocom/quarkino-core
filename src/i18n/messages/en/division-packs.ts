/**
 * English catalog — division packs: places an instance installs below its
 * provinces, one pack per country and depth.
 */
export const enDivisionPacks: Readonly<Record<string, string>> = {
  "division_packs.not_found": "No division pack has that key.",
  "division_packs.busy":
    "This pack is already being installed or uninstalled. Wait for it to finish.",
  "division_packs.requires": "Install {packs} first: this pack's places sit under theirs.",
  "division_packs.not_installed": "This pack is not installed.",
  "division_packs.required_by": "Uninstall {packs} first: their places sit under this pack's.",
  "division_packs.conflicts":
    "{count} place(s) another source holds stand where this pack would put its own. Rename or delete them, or let the pack take over the ones that came from a file.",
};
