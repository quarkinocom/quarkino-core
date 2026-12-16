import { describe, expect, it } from "vitest";
import { readSchemaSources } from "../../src/data/models/schema-source.js";

/**
 * `Asset` declares exactly one uniqueness, and `createAssetDeduped` depends on
 * it (#740, moved by #739).
 *
 * That function recovers the identical-bytes race by catching P2002 and
 * re-reading. It cannot ask WHICH constraint collided: the documented
 * `meta.target` is absent under Prisma 7's driver adapter, and the column only
 * appears at `meta.driverAdapterError.cause.constraint.fields`, which is an
 * adapter-specific shape a service should not read. A check written against
 * `meta.target` failed open and never matched.
 *
 * So the recovery is bounded by the MODEL instead: if `[checksum,
 * uploadPolicyId, organizationId, uploadIntent]` is the only uniqueness besides
 * the primary key, a P2002
 * from `asset.create` can only be that collision — and the row already holding
 * it is by definition the answer the call was computing.
 *
 * 🔴 It was `storageKey @unique` until #739, which dropped it so one stored
 * object can back several assets, one per policy. The guard is the same shape
 * and the premise it pins is different, which is exactly why it is written
 * against the schema rather than against a remembered fact. #910 widened it
 * again, with `uploadIntent`: the intent is a property of the UPLOAD rather
 * than of the bytes, so folding two uploads for two different form fields into
 * one row would hand the second uploader a row stamped for the first one's
 * field — a refusal at submit that re-uploading cannot clear, because the same
 * bytes dedupe to the same row again. The member is an empty STRING and not a
 * nullable column for the same reason the key exists: Postgres treats NULLs in
 * a unique index as distinct, so a nullable member would end the dedupe for
 * every upload that declares no intent.
 *
 * This test is the other half of that sentence. A second uniqueness on `Asset`
 * would make the recovery guess — it would swallow an unrelated collision and
 * hand back some row with matching bytes — and the failure would be silent,
 * because the request would succeed.
 *
 * A uniqueness that includes `id` is the exception, because it is implied by
 * the primary key: it collides only where the key does, and `asset.create`
 * mints a fresh id. M73 T73.4's `(organizationId, id)`, the key a module row's
 * foreign key points at (`docs/data-contract.md`), is one.
 */
describe("the premise createAssetDeduped rests on (#740)", () => {
  const block = /^model Asset \{$([\s\S]*?)^\}$/m.exec(readSchemaSources())?.[1];

  it("finds the model — the scanner, before the verdict", () => {
    expect(block, "model Asset not found; this test is measuring nothing").toBeDefined();
    expect(block).toContain("storageKey");
  });

  it("declares ONE uniqueness outside the primary key, and it is the composite", () => {
    const lines = (block ?? "").split("\n").map((line) => line.trim());
    const inline = lines
      .filter((line) => /(^|\s)@unique(\s|$)/.test(line) && !line.startsWith("//"))
      .map((line) => /^(\w+)/.exec(line)?.[1] ?? line);
    const composite = lines.filter((line) => line.startsWith("@@unique"));
    const holdsKey = (line: string) =>
      (/\[([^\]]*)\]/.exec(line)?.[1] ?? "")
        .split(",")
        .map((column) => column.trim())
        .includes("id");

    expect(
      inline,
      "an inline unique column on Asset. `storageKey` lost its uniqueness in #739 so one object " +
        "can back one row per policy; a new one makes createAssetDeduped's P2002 recovery a guess",
    ).toEqual([]);
    expect(
      composite.filter((line) => !holdsKey(line)),
      "exactly one composite uniqueness, and it is the one the dedupe reads back",
    ).toEqual([
      '@@unique([checksum, uploadPolicyId, organizationId, uploadIntent], map: "assets_bytes_policy_org_intent_key")',
    ]);
    expect(
      composite.filter(holdsKey),
      "a uniqueness holding the primary key collides only where the key does; the data " +
        "contract's is the one there is",
    ).toEqual(["@@unique([organizationId, id])"]);
  });

  it("keeps the intent member NOT NULL, because a NULL would stop deduping (#910)", () => {
    // The column is `String @default("")`, never `String?`. A nullable member
    // of a unique index does not collide with another NULL in Postgres, so the
    // media library would get one row per upload of identical bytes — the
    // behaviour #739 exists to prevent, lost silently and only visible as
    // storage growth.
    expect((block ?? "").replace(/\s+/g, " ")).toContain('uploadIntent String @default("")');
    expect((block ?? "").replace(/\s+/g, " ")).not.toContain("uploadIntent String?");
  });

  it("keeps storage_key indexed, because the media proxy resolves objects by it", () => {
    expect((block ?? "").replace(/\s+/g, " ")).toContain("@@index([storageKey])");
  });
});
