# Dependency licensing

This programme **distributes instances**. A white-label deployment is handed to a client as running
software, which means the obligations that attach on distribution attach to us — not the weaker set
that applies to software you only ever run yourself.

That single fact is the whole of this document. Everything below follows from it.

## The rule

**A runtime dependency must be permissively licensed.** MIT, ISC, BSD and Apache-2.0 are fine. A
copyleft licence — GPL, AGPL, LGPL in its static-linking sense — is not, because distributing a work
that includes it obliges us to offer the whole work's source under the same terms, to every client
we deliver an instance to.

A **development** dependency is a different question. It is not shipped, so its licence governs what
we may do in this repository rather than what a client receives. A GPL build tool is ordinarily fine;
a GPL library that ends up in `dependencies` is not.

The distinction that matters is therefore **shipped or not shipped**, and the test for it is the
lockfile rather than the import graph. "Nothing imports it any more" is not the bar — an unimported
package still installs, still lands in the image, and is still distributed.

## What happened, and why this file exists

`country-state-city` is **GPL-3.0**. It sat in `dependencies`, imported once, to seed reference data
(#711). It was the only copyleft package on the runtime path, and it was found by reading
`package.json` by hand.

M54 resolved it by **replacing the data rather than the library**. Two MIT-licensed sources —
`countries-list` and `country-region-data` — are read once by `scripts/geo/build-geo-seed.mjs`, which
writes a vendored extract to `src/services/reference/data/geo.json` carrying a provenance block (name, version,
licence, licence-file path, URL, retrieval date) written from the packages actually installed. The
seed imports that JSON and nothing else, so both generators are `devDependencies`, a production image
installs neither, and a client receives a data file rather than a library.

A vendored extract of permissively-licensed data is not a loophole: MIT permits redistribution with
attribution, and the provenance block is that attribution, kept beside the data instead of in a
document nobody opens.

## How it is enforced

`npm run licences:check` is a gate step (`static`, #749). It reads **`package-lock.json`**, walks what
`dependencies` reach — their optional and required-peer dependencies included — with node's own
resolution rule, and reads each package's own licence file as well as the manifest's `license` field.
It fails, naming the package and the chain that ships it, when a shipped package is:

- **strong copyleft** (GPL, AGPL, SSPL, …) — never acceptable, and no review can accept it;
- **weak copyleft** (LGPL, MPL, EPL, …) not reviewed in `scripts/licences/policy.ts`, or reviewed
  under a licence it no longer carries;
- **unknown** — no licence in the manifest and none recognisable in a licence file;
- **stricter in its licence file than in its manifest** — the disagreement #711 taught.

A review that matches nothing shipped fails too, so the list cannot become a set of exemptions
waiting for the next package of that name. `devDependencies` are not walked: they are not shipped.

The walk was cross-checked against npm's own classification when it was written: it reaches exactly
the packages the lockfile marks as neither `dev` nor `devOptional`, no more and no fewer.

### What is reviewed today, and why it may ship

| Package                                   | Licence                                      | Why it may ship                                                                                                                                                                                                                                                                             |
| ----------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@img/sharp-*`                            | LGPL-3.0-or-later                            | sharp's prebuilt libvips, loaded **dynamically** and unmodified; the licence and notices travel inside the package, the `.so` stays a separate replaceable file, and the source is upstream libvips at the version its `versions.json` names. Vendoring or patching libvips would end this. |
| `@img/sharp-win32-*`, `@img/sharp-wasm32` | Apache-2.0 AND LGPL-3.0-or-later (… AND MIT) | the same position, for builds that are optional and never installed on the Linux image an instance runs.                                                                                                                                                                                    |
| `elkjs`                                   | EPL-2.0                                      | reached only through the Prisma CLI (`prisma` → `@prisma/studio-core`), which the image ships to apply migrations. Copyleft per FILE, as MPL is: unmodified source in `node_modules`, imported by nothing of ours. Patching or bundling it would put the patch under EPL.                   |
| `web-push`                                | MPL-2.0                                      | copyleft per FILE: a Larger Work may combine it (MPL-2.0 §3.3), and the MPL files ship as unmodified source. Patching it would put the patch under MPL.                                                                                                                                     |

`seq-queue` is worth knowing about: its manifest names no licence at all, and its `LICENSE` file is
MIT. Without reading the file, the check would have had to guess.

## Adding a runtime dependency

1. Check the licence in the package's own `LICENSE` file, not only the `license` field.
2. If it is copyleft, do not add it to `dependencies`. Prefer a permissive alternative; if the data
   is the point rather than the code, vendor an extract from a permissive source, with provenance.
3. If it is a build-time need, `devDependencies` — and confirm nothing on the runtime path imports it.
