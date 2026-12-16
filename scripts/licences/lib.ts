/**
 * What a client receives, by licence (#749).
 *
 * This programme DISTRIBUTES instances, so a copyleft licence on anything that
 * ships attaches to us — see `docs/dependency-licensing.md`. #711 was a GPL-3.0
 * package in `dependencies`, found by reading `package.json` by eye a milestone
 * after it landed, and the guard left behind named that one package. This is the
 * general form, and it reads the two things that actually answer the question:
 *
 * - **the lockfile**, because `npm ci` installs from it: a package nobody imports
 *   still installs, still lands in the image, and is still distributed, and one
 *   arriving TRANSITIVELY is the likelier shape and the one nobody reviews;
 * - **each package's own licence file**, not only the manifest's `license` field,
 *   because the two disagree — and a manifest with no field at all
 *   (`seq-queue`, today) is only answered by the file.
 *
 * The runtime closure is what `dependencies` (and their optional and peer
 * dependencies) reach, walked with node's own resolution rule so that a finding
 * can name its PATH: "X is GPL-3.0 and is reachable via A → B → X" is something
 * to act on; "licence check failed" is not. `devDependencies` are not walked —
 * they are not shipped, and their licences govern this repository rather than
 * what a client receives.
 *
 * Pure over its inputs (the lockfile object and a file reader), so the rules are
 * testable without an installed tree.
 */

/** How a licence constrains distribution, from most to least permissive. */
export type Strength = "permissive" | "weak-copyleft" | "strong-copyleft" | "unknown";

const RANK: Record<Strength, number> = {
  permissive: 0,
  "weak-copyleft": 1,
  unknown: 2,
  "strong-copyleft": 3,
};

/** SPDX ids that impose nothing a distributor has to answer for beyond notice. */
const PERMISSIVE = new Set(
  [
    "0BSD",
    "Apache-2.0",
    "BlueOak-1.0.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "BSD-3-Clause-Clear",
    "CC-BY-3.0",
    "CC-BY-4.0",
    "CC0-1.0",
    "ISC",
    "MIT",
    "MIT-0",
    "Python-2.0",
    "Unlicense",
    "WTFPL",
    "Zlib",
  ].map((id) => id.toLowerCase()),
);

/** File- or library-level copyleft: shippable unmodified, with obligations. */
const WEAK = /^(?:lgpl|mpl|epl|cddl|cpl)-/i;

/** The whole work, under the same terms, to every recipient. */
const STRONG = /^(?:a?gpl|sspl|eupl|osl|cc-by-sa|cc-by-nc)-?/i;

/** One SPDX licence id, with any `WITH <exception>` and `+` removed. */
function strengthOfId(raw: string): Strength {
  const id = raw
    .replace(/\s+with\s+.*$/i, "")
    .replace(/\+$/, "")
    .trim();
  if (PERMISSIVE.has(id.toLowerCase())) return "permissive";
  if (WEAK.test(id)) return "weak-copyleft";
  if (STRONG.test(id)) return "strong-copyleft";
  return "unknown";
}

/**
 * The strength of an SPDX expression.
 *
 * `OR` is the licensee's choice, so it takes the most permissive branch; `AND`
 * binds tighter and takes the least. Parsed rather than split, because stripping
 * parentheses changes what `MIT AND (BSD-3-Clause OR GPL-3.0)` means. Lower-case
 * operators are accepted — `"MIT and ISC"` is in the lockfile today.
 */
export function strengthOf(expression: string | null | undefined): Strength {
  if (!expression || !expression.trim()) return "unknown";
  const tokens = expression.match(/\(|\)|[^\s()]+(?:\s+with\s+[^\s()]+)?/gi) ?? [];
  let at = 0;
  const best = (a: Strength, b: Strength) => (RANK[a] <= RANK[b] ? a : b);
  const worst = (a: Strength, b: Strength) => (RANK[a] >= RANK[b] ? a : b);

  const primary = (): Strength => {
    const token = tokens[at++];
    if (token === undefined) return "unknown";
    if (token === "(") {
      const inner = either();
      if (tokens[at] === ")") at += 1;
      return inner;
    }
    return strengthOfId(token);
  };
  const both = (): Strength => {
    let result = primary();
    while (tokens[at]?.toLowerCase() === "and") {
      at += 1;
      result = worst(result, primary());
    }
    return result;
  };
  const either = (): Strength => {
    let result = both();
    while (tokens[at]?.toLowerCase() === "or") {
      at += 1;
      result = best(result, both());
    }
    return result;
  };
  return either();
}

/**
 * What a licence FILE says, when it says it plainly — or null.
 *
 * 🔴 Order matters. The MPL-2.0 and EPL-2.0 texts both NAME the GNU GPL (as a
 * "Secondary License" the covered code may be combined with), so a GPL match
 * checked first reads `elkjs`'s EPL-2.0 file as GPL. That was measured over the
 * installed runtime tree before this was written; it was the only disagreement.
 */
const TEXT_SIGNATURES: readonly [RegExp, string][] = [
  [/GNU AFFERO GENERAL PUBLIC LICENSE/i, "AGPL-3.0"],
  [/GNU (?:LESSER|LIBRARY) GENERAL PUBLIC LICENSE/i, "LGPL-3.0"],
  [/Mozilla Public License/i, "MPL-2.0"],
  [/Eclipse Public License/i, "EPL-2.0"],
  [/GNU GENERAL PUBLIC LICENSE/i, "GPL-3.0"],
  [/Permission is hereby granted, free of charge/i, "MIT"],
  [/Permission to use, copy, modify, and\/or distribute/i, "ISC"],
  [/Redistribution and use in source and binary forms/i, "BSD-3-Clause"],
  [/Apache License/i, "Apache-2.0"],
];

export function licenceFromText(text: string): string | null {
  for (const [signature, id] of TEXT_SIGNATURES) if (signature.test(text)) return id;
  return null;
}

/** The lockfile shape this reads — `lockfileVersion` 2 or 3. */
export interface LockPackage {
  name?: string;
  version?: string;
  license?: string | { type?: string };
  dev?: boolean;
  dependencies?: Record<string, string>;
  /** Carried by the root entry, and deliberately never walked: not shipped. */
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

export interface Lockfile {
  lockfileVersion?: number;
  packages: Record<string, LockPackage>;
}

/** The package name at a lockfile path — `node_modules/@img/x` → `@img/x`. */
export function nameAt(path: string): string {
  return path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
}

/** Node's resolution rule over lockfile paths: the nearest `node_modules/<name>`. */
function resolve(packages: Lockfile["packages"], from: string, name: string): string | null {
  let base = from;
  for (;;) {
    const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    if (packages[candidate]) return candidate;
    if (!base) return null;
    const cut = base.lastIndexOf("/node_modules/");
    base = cut === -1 ? "" : base.slice(0, cut);
  }
}

/**
 * Every package `dependencies` reaches, each with the chain of names from the
 * root — breadth-first, so the chain is a shortest one.
 */
export function runtimeClosure(lock: Lockfile): Map<string, string[]> {
  const packages = lock.packages;
  const root = packages[""] ?? {};
  const reached = new Map<string, string[]>();
  const queue: string[] = [];
  const edges = (pkg: LockPackage) => [
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.optionalDependencies ?? {}),
    // A peer is installed by npm 7+ unless it is marked optional.
    ...Object.keys(pkg.peerDependencies ?? {}).filter(
      (name) => !pkg.peerDependenciesMeta?.[name]?.optional,
    ),
  ];
  for (const name of edges(root)) {
    const at = resolve(packages, "", name);
    if (at && !reached.has(at)) {
      reached.set(at, [name]);
      queue.push(at);
    }
  }
  while (queue.length > 0) {
    const from = queue.shift()!;
    const chain = reached.get(from)!;
    for (const name of edges(packages[from]!)) {
      const at = resolve(packages, from, name);
      if (at && !reached.has(at)) {
        reached.set(at, [...chain, name]);
        queue.push(at);
      }
    }
  }
  return reached;
}

/** A shipped package whose licence was reviewed and accepted, with the reason. */
export interface Reviewed {
  /** The manifest licence as reviewed. A package whose licence CHANGES fails again. */
  licence: string;
  reason: string;
}

/**
 * The review that covers a package: an exact name first, then the LONGEST
 * matching prefix. `@img/sharp-*` covers `@img/sharp-libvips-linux-x64`, and
 * `@img/sharp-win32-*` — naming a different licence — has to win over it for
 * the Windows builds rather than lose to whichever entry was written first.
 */
function reviewFor(
  reviewed: Readonly<Record<string, Reviewed>>,
  name: string,
): [string, Reviewed] | null {
  if (reviewed[name]) return [name, reviewed[name]];
  let found: [string, Reviewed] | null = null;
  for (const [pattern, entry] of Object.entries(reviewed)) {
    if (!pattern.endsWith("*") || !name.startsWith(pattern.slice(0, -1))) continue;
    if (!found || pattern.length > found[0].length) found = [pattern, entry];
  }
  return found;
}

export interface LicenceFinding {
  path: string;
  name: string;
  message: string;
}

/**
 * Every shipped package that is not plainly permissive and not reviewed — and
 * every review that no longer describes anything.
 *
 * `readLicenceFile` returns the text of the package's licence file, or null when
 * it has none or is not installed (an optional binary for another platform).
 */
export function licenceFindings(
  lock: Lockfile,
  reviewed: Readonly<Record<string, Reviewed>>,
  readLicenceFile: (path: string) => string | null,
): { findings: LicenceFinding[]; checked: number } {
  const findings: LicenceFinding[] = [];
  const used = new Set<string>();
  const closure = runtimeClosure(lock);

  for (const [path, chain] of closure) {
    const pkg = lock.packages[path]!;
    const name = nameAt(path);
    const manifest = typeof pkg.license === "string" ? pkg.license : (pkg.license?.type ?? null);
    const text = readLicenceFile(path);
    const fromFile = text ? licenceFromText(text) : null;
    const via = chain.join(" → ");

    // The manifest names the licence; the file is read to catch the two
    // disagreeing (#711) and to answer a manifest that names nothing.
    const declared = manifest ?? fromFile;
    let strength = strengthOf(declared);
    let described = declared ?? "no licence in the manifest or a recognisable licence file";
    if (manifest && fromFile && RANK[strengthOf(fromFile)] > RANK[strengthOf(manifest)]) {
      strength = strengthOf(fromFile);
      described = `${manifest} in the manifest, but its licence file reads ${fromFile}`;
    }
    if (strength === "permissive") continue;

    const review = reviewFor(reviewed, name);
    if (review) {
      const [pattern, entry] = review;
      used.add(pattern);
      if (strength !== "strong-copyleft" && entry.licence === (manifest ?? fromFile)) continue;
      findings.push({
        path,
        name,
        message:
          `${name} is ${described}, but its review (\`${pattern}\`) accepted ${entry.licence} — ` +
          `the licence changed, so it needs reviewing again. Reachable via ${via}.`,
      });
      continue;
    }
    findings.push({
      path,
      name,
      message:
        `${name} is ${described} (${strength}) and is shipped: reachable from \`dependencies\` ` +
        `via ${via}.`,
    });
  }

  for (const pattern of Object.keys(reviewed)) {
    if (!used.has(pattern)) {
      findings.push({
        path: "",
        name: pattern,
        message:
          `the review \`${pattern}\` matches no shipped package that needs one — remove it, or ` +
          "it becomes an exemption waiting for the next package of that name.",
      });
    }
  }
  return { findings, checked: closure.size };
}
