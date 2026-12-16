import { describe, expect, it } from "vitest";
import {
  licenceFindings,
  licenceFromText,
  runtimeClosure,
  strengthOf,
  type Lockfile,
} from "../../scripts/licences/lib.js";
import { REVIEWED } from "../../scripts/licences/policy.js";

/**
 * The licence gate (#749): what a client receives, read from the lockfile and
 * each package's own licence file. Synthetic lockfiles, so each rule is
 * exercised on the shape it exists for rather than on whatever the tree holds
 * today.
 */

const lock = (packages: Lockfile["packages"]): Lockfile => ({ lockfileVersion: 3, packages });
const noFiles = () => null;

describe("strengthOf — an SPDX expression, parsed", () => {
  it.each([
    ["MIT", "permissive"],
    ["MIT and ISC", "permissive"],
    ["(MIT OR Apache-2.0)", "permissive"],
    ["MIT OR GPL-3.0", "permissive"],
    ["MIT AND GPL-3.0", "strong-copyleft"],
    ["MIT AND (BSD-3-Clause OR GPL-3.0)", "permissive"],
    ["(GPL-3.0 OR MIT) AND LGPL-3.0-or-later", "weak-copyleft"],
    ["LGPL-3.0-or-later", "weak-copyleft"],
    ["MPL-2.0", "weak-copyleft"],
    ["GPL-2.0+", "strong-copyleft"],
    ["GPL-2.0 WITH Classpath-exception-2.0", "strong-copyleft"],
    ["AGPL-3.0-only", "strong-copyleft"],
    ["SEE LICENSE IN LICENSE.md", "unknown"],
  ])("%s → %s", (expression, strength) => {
    expect(strengthOf(expression)).toBe(strength);
  });

  it("calls a missing licence unknown, never permissive", () => {
    expect(strengthOf(undefined)).toBe("unknown");
    expect(strengthOf("")).toBe("unknown");
  });
});

describe("licenceFromText — what a licence FILE says", () => {
  it("reads EPL and MPL texts as themselves, though both name the GNU GPL", () => {
    // Measured before writing: `elkjs`'s EPL-2.0 file was the one place a GPL
    // match checked first would have been wrong.
    const epl =
      "Eclipse Public License - v 2.0 … Secondary Licenses … GNU General Public License, " +
      "Version 2.0";
    const mpl = "Mozilla Public License Version 2.0 … the GNU General Public License";
    expect(licenceFromText(epl)).toBe("EPL-2.0");
    expect(licenceFromText(mpl)).toBe("MPL-2.0");
  });

  it("tells LGPL and AGPL from GPL, whose name each contains", () => {
    expect(licenceFromText("GNU LESSER GENERAL PUBLIC LICENSE Version 3")).toBe("LGPL-3.0");
    expect(licenceFromText("GNU AFFERO GENERAL PUBLIC LICENSE Version 3")).toBe("AGPL-3.0");
    expect(licenceFromText("GNU GENERAL PUBLIC LICENSE Version 3")).toBe("GPL-3.0");
    expect(licenceFromText("Permission is hereby granted, free of charge, to any person")).toBe(
      "MIT",
    );
  });
});

describe("the runtime closure", () => {
  const tree = lock({
    "": { dependencies: { app: "1" }, devDependencies: { tool: "1" } },
    "node_modules/app": { license: "MIT", dependencies: { lib: "1" } },
    "node_modules/lib": { license: "MIT", dependencies: { deep: "2" } },
    // `lib` resolves `deep` to ITS nested copy, not the hoisted one.
    "node_modules/lib/node_modules/deep": { license: "MIT" },
    "node_modules/deep": { license: "MIT", dev: true },
    "node_modules/tool": { license: "GPL-3.0", dev: true },
  });

  it("walks what `dependencies` reach, with node's resolution rule, and not devDependencies", () => {
    const reached = runtimeClosure(tree);
    expect([...reached.keys()].sort()).toEqual([
      "node_modules/app",
      "node_modules/lib",
      "node_modules/lib/node_modules/deep",
    ]);
    expect(reached.get("node_modules/lib/node_modules/deep")).toEqual(["app", "lib", "deep"]);
  });
});

describe("licenceFindings", () => {
  it("🔴 names a copyleft package that arrives TRANSITIVELY, with its path from the root", () => {
    const { findings } = licenceFindings(
      lock({
        "": { dependencies: { app: "1" } },
        "node_modules/app": { license: "MIT", dependencies: { geo: "1" } },
        "node_modules/geo": { license: "GPL-3.0" },
      }),
      {},
      noFiles,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toContain("geo is GPL-3.0");
    expect(findings[0]!.message).toContain("via app → geo");
  });

  it("does not look at a development dependency — it is not shipped", () => {
    const { findings } = licenceFindings(
      lock({
        "": { devDependencies: { tool: "1" } },
        "node_modules/tool": { license: "GPL-3.0", dev: true },
      }),
      {},
      noFiles,
    );
    expect(findings).toEqual([]);
  });

  it("🔴 believes the licence FILE when it is stricter than the manifest (#711's lesson)", () => {
    const { findings } = licenceFindings(
      lock({
        "": { dependencies: { geo: "1" } },
        "node_modules/geo": { license: "MIT" },
      }),
      {},
      (path) => (path === "node_modules/geo" ? "GNU GENERAL PUBLIC LICENSE Version 3" : null),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]!.message).toContain(
      "MIT in the manifest, but its licence file reads GPL-3.0",
    );
  });

  it("answers a manifest with no licence from its file, and flags one with neither", () => {
    const tree = lock({
      "": { dependencies: { queue: "1", mystery: "1" } },
      "node_modules/queue": {},
      "node_modules/mystery": {},
    });
    const { findings } = licenceFindings(tree, {}, (path) =>
      path === "node_modules/queue"
        ? "(The MIT License) Permission is hereby granted, free of charge"
        : null,
    );
    expect(findings.map((finding) => finding.name)).toEqual(["mystery"]);
    expect(findings[0]!.message).toContain("no licence in the manifest");
  });

  it("accepts a reviewed weak copyleft — and asks again when its licence changes", () => {
    const tree = (license: string) =>
      lock({ "": { dependencies: { push: "1" } }, "node_modules/push": { license } });
    const reviewed = { push: { licence: "MPL-2.0", reason: "reviewed" } };
    expect(licenceFindings(tree("MPL-2.0"), reviewed, noFiles).findings).toEqual([]);
    const changed = licenceFindings(tree("EPL-2.0"), reviewed, noFiles).findings;
    expect(changed).toHaveLength(1);
    expect(changed[0]!.message).toContain("needs reviewing again");
  });

  it("🔒 cannot accept STRONG copyleft through a review, whatever the review says", () => {
    const { findings } = licenceFindings(
      lock({ "": { dependencies: { geo: "1" } }, "node_modules/geo": { license: "GPL-3.0" } }),
      { geo: { licence: "GPL-3.0", reason: "we would like to" } },
      noFiles,
    );
    expect(findings).toHaveLength(1);
  });

  it("uses the most specific review, not the first one written", () => {
    const tree = lock({
      "": { dependencies: { "@img/sharp-win32-x64": "1", "@img/sharp-libvips-linux-x64": "1" } },
      "node_modules/@img/sharp-win32-x64": { license: "Apache-2.0 AND LGPL-3.0-or-later" },
      "node_modules/@img/sharp-libvips-linux-x64": { license: "LGPL-3.0-or-later" },
    });
    const reviewed = {
      "@img/sharp-*": { licence: "LGPL-3.0-or-later", reason: "libvips" },
      "@img/sharp-win32-*": { licence: "Apache-2.0 AND LGPL-3.0-or-later", reason: "windows" },
    };
    expect(licenceFindings(tree, reviewed, noFiles).findings).toEqual([]);
  });

  it("fails on a review that no longer matches anything shipped", () => {
    const { findings } = licenceFindings(
      lock({ "": { dependencies: {} } }),
      { gone: { licence: "MPL-2.0", reason: "was here" } },
      noFiles,
    );
    expect(findings.map((finding) => finding.name)).toEqual(["gone"]);
  });
});

describe("the reviews on record (scripts/licences/policy.ts)", () => {
  it("accepts no strong copyleft, and gives every acceptance a reason worth reading", () => {
    for (const [pattern, entry] of Object.entries(REVIEWED)) {
      expect.soft(strengthOf(entry.licence), pattern).not.toBe("strong-copyleft");
      expect.soft(entry.reason.length, `${pattern}: a reason, not a label`).toBeGreaterThan(120);
    }
  });
});
