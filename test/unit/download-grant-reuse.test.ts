import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * The buyer's library reuses M18's grant, and does not become a second one
 * (M62b T62.8).
 *
 * ## Why this is a source-shape test
 *
 * A second grant implementation does not fail anything. It works — that is the
 * problem. It has its own token, its own expiry, its own idea of what "used"
 * means, and it passes every behavioural test written for it; what it does not
 * have is M18's revocation, its atomic single-use consume, or its IP binding,
 * and none of those absences are visible in a diff that adds a file. The
 * failure mode is a surface that looks finished and is missing the parts
 * somebody already thought about.
 *
 * So the rule is stated where it can be enforced: grants are minted, hashed and
 * spent in ONE place, and the corpus is read off the filesystem so a fourth
 * file is checked without anybody remembering to add it here.
 */

const SRC = join(process.cwd(), "src");

/**
 * Models whose NAME carries "Grant" and which are not a download grant.
 *
 * 🔒 An entry is a DECISION, and a narrow one: it says this model does not hand
 * anybody a file, so M18's revocation, single-use consume and IP binding are
 * not the rules it should have been built from. It does NOT excuse a second way
 * to download. Anything that lets a caller READ an Asset belongs to
 * `DownloadGrant`, and no entry here can make it otherwise.
 *
 * The list is a ratchet in the shape `setting-reader-overlay.test.ts` uses: an
 * entry naming a model the schema no longer declares FAILS, so an excuse cannot
 * outlive the thing it excused, and a new `*Grant*` model still fails this test
 * until somebody writes down which of the two it is.
 */
const NOT_A_DOWNLOAD_GRANT: Readonly<Record<string, string>> = {
  UploadGrant:
    "the direct-to-storage upload grant (M60 T60.2). It runs the other way: it authorises a " +
    "WRITE of bytes the caller supplies, is spent by a confirm that creates the Asset, and " +
    "hands out nothing to read. Reusing M18's machinery would mean inheriting rules about " +
    "revoking a reader's access to a file that does not exist yet, and a `used_count` for a " +
    "thing that is used exactly once by construction.",
};

/** The one module allowed to write grant rows. */
const GRANT_REPOSITORY = join("repositories", "content", "download-grant.repository.ts");

/** Every `.ts` under `src/`, excluding the generated client. */
function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "generated") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, acc);
    else if (name.endsWith(".ts")) acc.push(full);
  }
  return acc;
}

const FILES = sourceFiles(SRC);
const read = (path: string) => readFileSync(path, "utf8");

describe("the download grant has exactly one implementation (T62.8)", () => {
  it("writes grant rows in one module only", () => {
    const writers = FILES.filter((file) =>
      /prisma\.downloadGrant\.(create|createMany|update|updateMany|upsert|delete|deleteMany)/.test(
        read(file),
      ),
    ).map((file) => file.slice(SRC.length + 1));
    expect(writers).toEqual([GRANT_REPOSITORY]);
  });

  it("reads grant rows in the repository, and in the subject-access export", () => {
    // Reads matter as much as writes: a second read is where a second set of
    // validity rules gets written — one that forgets `revokedAt`, or expiry.
    //
    // The export is the exception and is not a grant path at all: M42's right
    // of access copies every row held about a person, grants included, and it
    // asks no question about validity because it is not deciding anything.
    const readers = FILES.filter((file) =>
      /prisma\.downloadGrant\.(find|count|aggregate)/.test(read(file)),
    )
      .map((file) => file.slice(SRC.length + 1))
      .sort();
    expect(readers).toEqual([
      join("repositories", "content", "download-grant.repository.ts"),
      join("services", "privacy", "export-records.ts"),
    ]);
  });

  it("mints a grant token in exactly three services, all the same way", () => {
    // M18's lead form, M29's purchase hook and M62b's library. Each produces
    // 256 bits and persists only the SHA-256; a fourth would be a fourth
    // opinion about what a download token is.
    const minters = FILES.filter((file) => {
      const src = read(file);
      return /download-grant\.repository\.js/.test(src) && /randomBytes\(32\)/.test(src);
    })
      .map((file) => file.slice(SRC.length + 1))
      .sort();
    expect(minters).toEqual([
      join("services", "content", "album-lead.service.ts"),
      join("services", "order", "download-library.service.ts"),
      join("services", "order", "order-downloads.service.ts"),
    ]);
    // …and each hashes it, rather than storing what it minted.
    for (const file of minters) {
      expect(read(join(SRC, file)), file).toMatch(/createHash\("sha256"\)/);
    }
  });

  it("spends a grant through the atomic consume, nowhere else", () => {
    // `consumeGrant` is one UPDATE with `revoked_at IS NULL AND used_count <
    // max_uses` in its own predicate. A hand-written increment beside it is a
    // lost update, and a concurrent double-click is how it is found.
    const spenders = FILES.filter((file) => /consumeGrant\(/.test(read(file)))
      .map((file) => file.slice(SRC.length + 1))
      .sort();
    expect(spenders).toEqual([
      GRANT_REPOSITORY,
      join("services", "content", "album-lead.service.ts"),
    ]);
  });

  it("keeps the library service off the model entirely", () => {
    const src = read(join(SRC, "services", "order", "download-library.service.ts"));
    expect(src).not.toMatch(/prisma\.downloadGrant/);
    expect(src).toMatch(/from "\.\.\/\.\.\/repositories\/content\/download-grant\.repository\.js"/);
  });

  it("declares no second grant model", () => {
    const schema = readSchemaSources();
    // `noUncheckedIndexedAccess` types a capture group as `string | undefined`,
    // and these names index the allow-list below.
    const models = [...schema.matchAll(/^model (\w*Grant\w*) \{/gm)]
      .map((m) => m[1])
      .filter((name): name is string => name !== undefined);
    const downloadish = models.filter((name) => NOT_A_DOWNLOAD_GRANT[name] === undefined);
    expect(
      downloadish,
      "a second model that grants a download — it will get its own expiry, its own idea of " +
        '"used", and none of M18\'s revocation. Reuse `DownloadGrant`, or say here why this ' +
        "one hands out nothing:\n  " +
        downloadish.join("\n  "),
    ).toEqual(["DownloadGrant"]);

    // The other direction, and the one an allow-list normally loses: an excuse
    // for a model that is gone silences nothing and hides that it is stale.
    const ghosts = Object.keys(NOT_A_DOWNLOAD_GRANT).filter((name) => !models.includes(name));
    expect(ghosts, "excused and absent from the schema — delete the entry").toEqual([]);

    // A denial without a reason is indistinguishable from an oversight.
    for (const [name, reason] of Object.entries(NOT_A_DOWNLOAD_GRANT)) {
      expect(reason.length, `${name} needs a written reason`).toBeGreaterThan(80);
    }
  });
});
