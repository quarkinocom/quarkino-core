/**
 * dependency-cruiser (M76 T76.1): the import graph of `src/`, and the one
 * rule it can hold on its own. `npm run deps:check` reads this file, so the
 * gate and `npx depcruise src --config .dependency-cruiser.cjs` see the same
 * graph.
 *
 * The boundary rules (the kernel imports no module; a module reaches another
 * only through its public entry) are not written here. They need to know
 * which files a module owns, and that is D70.1's table in
 * `scripts/deps/owners.ts` plus what each manifest imports, which a path
 * regex cannot say. `scripts/deps/check.ts` measures them on this graph.
 */
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular-at-runtime",
      severity: "error",
      comment:
        "A cycle of value imports: at runtime one of its files reads another's exports before " +
        "they exist. A cycle closed only by `import type` is erased by the compiler and is not one.",
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    },
  ],
  options: {
    // `import type` is kept in the graph, marked `type-only`, so the rules can
    // tell a runtime edge from a compile-time one (T76.1 AC3).
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    exclude: { path: ["^src/generated/", "\\.test\\.ts$"] },
    doNotFollow: { path: ["node_modules"] },
  },
};
