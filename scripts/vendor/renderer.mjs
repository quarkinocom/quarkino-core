/**
 * Vendor the invoice renderer's two binary artefacts (T62.5, #316):
 * the Typst compiler and the Noto Naskh Arabic font.
 *
 * Everything is PINNED — URL, version and sha256 live here, in one place —
 * and verification is fail-closed: a hash mismatch deletes the download and
 * exits non-zero, because a renderer built from an unverified binary is a
 * supply-chain door on the machine that prints customers' invoices.
 *
 * The font is vendored for the same reason the compiler is: the renderer runs
 * `--ignore-system-fonts`, so what an invoice looks like can never depend on
 * which fonts a host happens to have. A missing vendored font is not a
 * degraded render — the renderer refuses to produce a PDF at all (the
 * glyph-coverage guard in `typst.ts`), and this script is how the font gets
 * where the guard expects it.
 *
 * Licences (recorded per the T62.5 DoD): Typst is Apache-2.0; Noto Naskh
 * Arabic is SIL OFL 1.1. Both permit redistribution in a built image. Neither
 * artefact is committed — `vendor/` is gitignored and this script rebuilds it
 * byte-identically from the pins.
 *
 * Usage: node scripts/vendor/renderer.mjs        (idempotent; re-verifies)
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const VENDOR = join(ROOT, "vendor");
const BIN_DIR = join(VENDOR, "typst");
const FONT_DIR = join(VENDOR, "fonts");

/** The one platform this instance builds and tests on. */
const TRIPLE = "x86_64-unknown-linux-musl";

const TYPST = {
  version: "v0.15.1",
  url: `https://github.com/typst/typst/releases/download/v0.15.1/typst-${TRIPLE}.tar.xz`,
  sha256: "a6d077d0a95eed5a2eba715b2dae06be954f624ccbf85758a03f389ded33118c",
  archive: join(VENDOR, "typst.tar.xz"),
  binary: join(BIN_DIR, "typst"),
};

// v2.016 DELIBERATELY, not latest. From v2.017 the notofonts build emits
// dotted letters as skeleton + dot glyphs that both carry the character in
// ToUnicode, so pdftotext prints every dotted letter twice and splits words
// across lines — which breaks AC 3's extraction comparison and any user
// copying text from their own invoice. Bisected v2.013–v2.021 in this
// runtime: clean through v2.016, doubled from v2.017. Re-test with the AC 3
// suite before ever bumping this pin.
const NASKH = {
  version: "v2.016",
  url: "https://github.com/notofonts/arabic/releases/download/NotoNaskhArabic-v2.016/NotoNaskhArabic-v2.016.zip",
  sha256: "2b6a3f30f21d27bc6b75b40a350221e12e64b753604d613bf3ddf71cdbe331ac",
  archive: join(VENDOR, "noto-naskh-arabic.zip"),
  /** The static weights the template uses; the variable font is not extracted. */
  faces: ["NotoNaskhArabic-Regular.ttf", "NotoNaskhArabic-Bold.ttf"],
};

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function fetchVerified(pin) {
  if (existsSync(pin.archive) && sha256(pin.archive) === pin.sha256) return;
  console.log(`downloading ${pin.url}`);
  // 🔴 Retried, because one `curl` to a third party is a CI outage waiting for
  // a bad minute. Pipeline 6817's `test_job 1/2` failed on exactly this — not a
  // test, not a hash mismatch, just GitHub not answering once — and a red
  // pipeline that says nothing about the code is worse than a slow one.
  //
  // `--retry-all-errors` is the load-bearing flag: without it `--retry` covers
  // only transient HTTP statuses and timeouts, and a connection reset (which is
  // what this usually is) is not retried at all. The hash check below is
  // unchanged and still fail-closed, so a retry can never widen what is accepted
  // — it only gives the same verification another chance to run.
  execFileSync(
    "curl",
    [
      "-sSfL",
      "--max-time",
      "300",
      "--retry",
      "3",
      "--retry-delay",
      "2",
      "--retry-all-errors",
      "-o",
      pin.archive,
      pin.url,
    ],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  const got = sha256(pin.archive);
  if (got !== pin.sha256) {
    rmSync(pin.archive, { force: true });
    console.error(`sha256 MISMATCH for ${pin.url}\n  expected ${pin.sha256}\n  got      ${got}`);
    console.error("The download was deleted. Nothing was installed.");
    process.exit(1);
  }
}

if (process.arch !== "x64" || process.platform !== "linux") {
  console.error(
    `This vendor script pins ${TRIPLE} only (the instance's build and CI platform); ` +
      `refusing to guess a binary for ${process.platform}/${process.arch}.`,
  );
  process.exit(1);
}

mkdirSync(BIN_DIR, { recursive: true });
mkdirSync(FONT_DIR, { recursive: true });

// --- typst -------------------------------------------------------------------
fetchVerified(TYPST);
execFileSync("tar", [
  "-xJf",
  TYPST.archive,
  "-C",
  BIN_DIR,
  "--strip-components=1",
  `typst-${TRIPLE}/typst`,
]);
chmodSync(TYPST.binary, 0o755);
const version = execFileSync(TYPST.binary, ["--version"], { encoding: "utf8" }).trim();
if (!version.includes(TYPST.version.slice(1))) {
  console.error(`extracted binary reports "${version}", expected ${TYPST.version}`);
  process.exit(1);
}

// --- the font ----------------------------------------------------------------
fetchVerified(NASKH);
for (const face of NASKH.faces) {
  const bytes = execFileSync("unzip", ["-p", NASKH.archive, `NotoNaskhArabic/full/ttf/${face}`], {
    maxBuffer: 32 * 1024 * 1024,
  });
  writeFileSync(join(FONT_DIR, face), bytes);
}

console.log(`vendored: ${version} → ${TYPST.binary}`);
console.log(
  `vendored: Noto Naskh Arabic ${NASKH.version} (${NASKH.faces.join(", ")}) → ${FONT_DIR}`,
);
