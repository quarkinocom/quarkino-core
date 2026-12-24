/**
 * English catalog — division packs at the command line and in a recipe:
 * `quarkino division-pack` and the `divisionPack` step kind. The API's own
 * refusals (`division_packs.requires`, `.busy`, ...) are in `division-packs.ts`,
 * and the command prints those as they are.
 */
export const enDivisionPackOperator: Readonly<Record<string, string>> = {
  "division_packs.recipe.unknown": 'No division pack "{key}". This image carries {packs}.',
  "division_packs.cli.usage":
    "`division-pack` takes `list`, `install <key> [--adopt]` or `uninstall <key> [--dry-run]`, and `--locale <l>` for the language it answers in.",
  "division_packs.cli.state.not_installed": "not installed",
  "division_packs.cli.state.installed": "installed",
  "division_packs.cli.state.update_available": "installed {installed}; {version} available",
  "division_packs.cli.state.installing": "installing",
  "division_packs.cli.state.uninstalling": "uninstalling",
  "division_packs.cli.state.failed": "failed: {error}",
  "division_packs.cli.listed": "{count} division packs in this image.",
  "division_packs.cli.installed":
    "✓ {key} {version} installed: {created} places created, {updated} updated, {kept} kept as an operator left them, {dropped} no longer in the pack.",
  "division_packs.cli.uninstalled":
    "✓ {key} uninstalled: {deleted} places deleted, {retired} retired because something still names them. The names this pack gave the country's {namesKept} existing provinces are kept.",
  "division_packs.cli.dry_run":
    "{key} would be uninstalled: {deleted} places deleted and {retired} retired (named by {address} addresses, {shippingZone} shipping zones and {promotion} promotions; {placeBelow} other places below them). The names this pack gave the country's {namesKept} existing provinces would be kept. Nothing was changed.",
  "division_packs.cli.refused": "✖ {key}: {reason}",
};
