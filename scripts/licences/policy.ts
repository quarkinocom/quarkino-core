import type { Reviewed } from "./lib.js";

/**
 * Shipped packages that are not plainly permissive, each accepted on the record
 * (#749).
 *
 * An entry names the licence as reviewed; if the package's licence changes, the
 * check fails again and somebody reads it again. Strong copyleft (GPL, AGPL,
 * SSPL) cannot be accepted here at all: distributing it would oblige us to offer
 * the whole work's source under the same terms, to every client an instance goes
 * to — the rule in `docs/dependency-licensing.md`. An entry that matches nothing
 * shipped fails too, so this does not become a list of exemptions waiting for a
 * package of the same name.
 */
export const REVIEWED: Readonly<Record<string, Reviewed>> = {
  "@img/sharp-*": {
    licence: "LGPL-3.0-or-later",
    reason:
      "sharp's prebuilt libvips, one optional package per platform (the win32 and wasm builds " +
      "declare `Apache-2.0 AND LGPL-3.0-or-later`; see below). LGPL, not GPL: the library is " +
      "an unmodified shared object that sharp's native binding loads DYNAMICALLY, so the " +
      "instance is a work that uses the library rather than a derivative of it. The obligations " +
      "on distribution are kept by what is already shipped — the licence and third-party " +
      "notices travel inside each `@img/sharp-libvips-*` package, the `.so` stays a separate, " +
      "replaceable file in `node_modules`, and the source is upstream libvips at the version " +
      "its `versions.json` names. What would break this: vendoring libvips into our own " +
      "binary, or patching it.",
  },
  "@img/sharp-win32-*": {
    licence: "Apache-2.0 AND LGPL-3.0-or-later",
    reason:
      "the Windows builds of sharp, which bundle the binding (Apache-2.0) with libvips " +
      "(LGPL-3.0-or-later) in one package — the same dynamic-linking position as " +
      "`@img/sharp-*`. Optional, and never installed on the Linux image an instance runs.",
  },
  "@img/sharp-wasm32": {
    licence: "Apache-2.0 AND LGPL-3.0-or-later AND MIT",
    reason:
      "the WebAssembly build of sharp, for platforms with no native binary — same position as " +
      "`@img/sharp-win32-*`, plus an MIT loader. Optional; not installed on the instance image.",
  },
  "web-push": {
    licence: "MPL-2.0",
    reason:
      "Web Push delivery (M41). MPL-2.0 is copyleft per FILE: a Larger Work may combine it " +
      "with code under other terms (MPL-2.0 §3.3), and what must stay available is the source " +
      "of the MPL files themselves — which ship AS source, unmodified, in `node_modules`. " +
      "Patching it would put our patch under MPL; wrapping it does not.",
  },
  elkjs: {
    licence: "EPL-2.0",
    reason:
      "the graph-layout engine of Prisma Studio, reached only through the Prisma CLI " +
      "(`prisma` → `@prisma/studio-core` → `elkjs`), which the image ships because `quarkino " +
      "install` and `upgrade` apply migrations with it (#1447). EPL-2.0 is copyleft per FILE, " +
      "like MPL: it ships as unmodified source in `node_modules`, nothing of ours imports it, " +
      "and nothing of ours is combined with it into one work. Patching or bundling it would " +
      "put the patch under EPL; running `prisma studio` is not something an instance does.",
  },
};
