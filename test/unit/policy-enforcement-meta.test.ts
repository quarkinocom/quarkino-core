import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * No upload path writes an Asset without going through the enforcer
 * (M36 T36.1c AC6).
 *
 * This is the test that keeps the milestone true after the milestone. Four
 * paths each decided for themselves what an acceptable upload was — the media
 * library, a form FILE field, a UGC attachment and a case document — and only
 * one of them sniffed the bytes. Collapsing them into one enforcement point is
 * worth nothing if a fifth appears next quarter and quietly does not use it,
 * which is exactly how the four came to exist.
 *
 * So the rule is structural rather than reviewed: `createAsset` is called from
 * ONE file, and that file is the one that enforces. A new path either goes
 * through `acceptUpload` or fails here, by name.
 */

const SRC = join(import.meta.dirname, "../../src");

/**
 * The single module permitted to persist an Asset.
 *
 * Not "the media service" loosely — this exact path, because the point is that
 * there is one of them.
 */
const ENFORCING_MODULE = "services/media/media.service.ts";

/**
 * Files that may call `createAsset` without enforcing, with the reason.
 *
 * Empty, and it should stay that way. It exists so that an exemption has to be
 * WRITTEN DOWN rather than achieved by editing the assertion — the difference
 * between a rule with a documented exception and a rule somebody quietly
 * weakened.
 */
const EXEMPT: Record<string, string> = {};

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Every source file that calls `createAsset`, relative to `src/`. */
function assetWriters(): string[] {
  return sourceFiles(SRC)
    .filter((path) => /\bcreateAsset\s*\(/.test(readFileSync(path, "utf8")))
    .map((path) => path.slice(SRC.length + 1).replaceAll("\\", "/"))
    .filter((relative) => relative !== "repositories/media/asset.repository.ts");
}

describe("one enforcement path (T36.1c AC6)", () => {
  it("lets exactly one module persist an Asset, and it is the one that enforces", () => {
    const writers = assetWriters().filter((path) => !(path in EXEMPT));
    expect(
      writers,
      "A new upload path must call `acceptUpload` in media.service.ts rather than " +
        "`createAsset` directly — otherwise it decides for itself what an acceptable " +
        "file is, which is the state M36 T36.1c removed. Add it to the enforcing " +
        "module, or declare an exemption in EXEMPT with the reason.",
    ).toEqual([ENFORCING_MODULE]);
  });

  it("has that module call the enforcer rather than merely importing it", () => {
    const source = readFileSync(join(SRC, ENFORCING_MODULE), "utf8");
    expect(source).toMatch(/\benforcePolicy\s*\(/);
    // Every `createAsset` in the module is downstream of the one accept path.
    expect(source).toMatch(/export async function acceptUpload\(/);
  });

  it("keeps the four known upload paths pointed at it", () => {
    // Named individually, because "they all import something" is the assertion
    // that would still pass after somebody re-added a private check.
    const paths = {
      "controllers/media/media-admin.controller.ts": /uploadMedia\(/,
      "services/form/form-submission.service.ts": /uploadFormFile\(/,
      "services/ugc/ugc-attachment.service.ts": /acceptUpload\(/,
      "services/case/case-document.service.ts": /acceptUpload\(/,
    };
    for (const [relative, expected] of Object.entries(paths)) {
      const source = readFileSync(join(SRC, relative), "utf8");
      expect(source, `${relative} no longer routes through the enforcer`).toMatch(expected);
    }
  });

  it("leaves no path reading the retired global upload settings", () => {
    const offenders = sourceFiles(SRC).filter((path) =>
      // A CALL, not a mention: the module that retired them names them in a
      // comment saying so, and that comment is the documentation, not a caller.
      /\b(getMediaUploadPolicy|isDocumentMimeAllowed)\s*\(/.test(readFileSync(path, "utf8")),
    );
    expect(
      offenders.map((p) => p.slice(SRC.length + 1)),
      "the two global settings were retired in D36.4; a caller reading them is reading nothing",
    ).toEqual([]);
  });
});
