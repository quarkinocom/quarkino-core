import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * The Typst invocation (T62.5, #316) — and nothing else. What goes ON the page
 * is `typst-template.ts`; this module owns the process boundary.
 *
 * Everything about the call is pinned so the same document renders the same
 * bytes:
 *
 *  - the binary and fonts come from `vendor/` (scripts/vendor/renderer.mjs,
 *    sha256-verified, fail-closed) — never from the host. `--ignore-system-fonts`
 *    is what makes a render impossible to change by installing a font;
 *  - `--creation-timestamp` comes from the DOCUMENT, not the clock, which is
 *    most of AC 1 (the rest is Typst's own byte-determinism, measured in the
 *    T62.5a spike);
 *  - `--root` is the per-render scratch directory, so a hostile string that
 *    survived escaping still cannot read a file into the page;
 *  - stderr is STRICT: typst reports a missing font family as a warning on an
 *    exit-0 run (measured, 0.15.1), so any diagnostic output at all fails the
 *    render. A tofu invoice that looks delivered is the one outcome this
 *    module must never allow.
 */

const VENDOR_BIN = join(process.cwd(), "vendor", "typst", "typst");
const VENDOR_FONTS = join(process.cwd(), "vendor", "fonts");

export const VENDORED_FONT_FILES = [
  join(VENDOR_FONTS, "NotoNaskhArabic-Regular.ttf"),
  join(VENDOR_FONTS, "NotoNaskhArabic-Bold.ttf"),
] as const;

/** Where the renderer's binaries live — exported for tests and diagnostics. */
export function typstBinary(): string {
  return process.env.TYPST_VENDOR_BIN ?? VENDOR_BIN;
}

export function vendoredFontDir(): string {
  return process.env.TYPST_VENDOR_FONT_DIR ?? VENDOR_FONTS;
}

export function rendererAvailable(): boolean {
  return existsSync(typstBinary());
}

export interface CompileInput {
  /** The complete .typ source. */
  source: string;
  /** Seconds since epoch, stamped into the PDF; the document's own issue time. */
  creationTimestamp: number;
  /** Extra files (a logo image) written beside the source, by name. */
  assets?: Readonly<Record<string, Buffer>>;
}

export class TypstRenderError extends Error {
  constructor(
    message: string,
    readonly diagnostics: string,
  ) {
    super(message);
    this.name = "TypstRenderError";
  }
}

/** Compile one document to PDF bytes, or throw with Typst's own diagnostics. */
export async function compileTypst(input: CompileInput): Promise<Buffer> {
  const bin = typstBinary();
  if (!existsSync(bin)) {
    throw new TypstRenderError(
      `typst binary missing at ${bin} — run \`node scripts/vendor/renderer.mjs\``,
      "",
    );
  }
  const dir = await mkdtemp(join(tmpdir(), "invoice-render-"));
  try {
    await writeFile(join(dir, "main.typ"), input.source, "utf8");
    for (const [name, bytes] of Object.entries(input.assets ?? {})) {
      await writeFile(join(dir, name), bytes);
    }
    const args = [
      "compile",
      "--root",
      dir,
      "--ignore-system-fonts",
      "--font-path",
      vendoredFontDir(),
      "--creation-timestamp",
      String(Math.floor(input.creationTimestamp)),
      join(dir, "main.typ"),
      join(dir, "out.pdf"),
    ];
    let stderr = "";
    try {
      ({ stderr } = await execFileAsync(bin, args, {
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
        env: { PATH: process.env.PATH ?? "" },
      }));
    } catch (error) {
      const detail =
        error && typeof error === "object" && "stderr" in error ? String(error.stderr) : "";
      throw new TypstRenderError("typst compile failed", detail || String(error));
    }
    if (stderr.trim() !== "") {
      // Exit 0 with diagnostics is how a missing font family presents. Strict
      // on purpose: a warning-free render is part of the render's contract.
      throw new TypstRenderError("typst reported diagnostics on a successful exit", stderr.trim());
    }
    return await readFile(join(dir, "out.pdf"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
