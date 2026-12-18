import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FULL_FIELD_ACCESS,
  PUBLIC_FIELD_ACCESS,
  assertFieldPermissionsGrantable,
  fieldAccessFor,
  preserveWithheld,
  redactUnreadable,
  unreadableKeys,
  unwritableKeys,
} from "../../src/services/fields/permission.js";
import { validateFieldValue } from "../../src/services/fields/validate.js";
import type { FieldSpec } from "../../src/services/fields/types.js";

/**
 * Who may read a field, and who may write it (M58 T58.3, #192).
 *
 * Two questions, deliberately separate — and separate again from T58.2's
 * `visibleWhen`, which decides WHEN a field applies. The distinction is exit
 * criterion 6 of the milestone and it is asserted rather than documented:
 * hiding is presentation and does not withhold a value; a read permission
 * withholds it and says nothing about when it applies.
 *
 * ## The three failures this file is written against
 *
 * 🔴 **AC 3 — the silent erase.** An operator who cannot read a field fetches a
 * record, edits one other field, and puts it back. What they were never shown
 * is not in what they sent. A write path that replaces the record deletes it,
 * the response is a 200, and nothing anywhere says so. `preserveWithheld` is
 * the whole answer and this is why it exists as a function rather than as a
 * line somebody remembers.
 *
 * 🔒 **AC 5 — the permission nobody holds.** #691: the `claims` resource was
 * declared and gated on five routes and no capability expanded to a single one
 * of its permissions, so every request 403'd — including a super-admin's — and
 * every "an unauthorised actor is refused" test passed more easily than it
 * should have. A field naming an unreachable permission is that defect one
 * level down and worse, because the field is then indistinguishable from a
 * broken one.
 *
 * 🔒 **AC 6 — the second enforcement point.** One place per direction, asserted
 * structurally at the bottom of this file. A forgotten read check does not
 * throw, does not log, and looks exactly like a correct response.
 */
const SRC = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

const spec = (key: string, over: Partial<FieldSpec> = {}): FieldSpec => ({
  key,
  label: key,
  type: "text",
  strictness: "coercing",
  onEmpty: "null",
  ...over,
});

/** An actor holding exactly `content_types.view` and nothing else. */
const viewer = fieldAccessFor(["content_types.view", "content_types.edit"]);

const FIELDS = [
  spec("headline"),
  spec("margin", { readPermission: "orders.view" }),
  spec("notes", { writePermission: "orders.edit" }),
];

describe("who may read a field, and who may write it (T58.3)", () => {
  it("🔒 AC 1 — a field the actor may not read is ABSENT, not null and not marked", () => {
    const withheld = unreadableKeys(FIELDS, viewer);
    expect([...withheld]).toEqual(["margin"]);

    const redacted = redactUnreadable({ headline: "Hi", margin: 4200, notes: "n" }, withheld);
    // Absent identically to a field that does not exist. A null would say the
    // field exists and is empty; a marker would say it exists and is withheld.
    // Both are facts about a value the reader is not entitled to.
    expect("margin" in redacted).toBe(false);
    expect(redacted).toEqual({ headline: "Hi", notes: "n" });
  });

  it("the read permission is the floor for the write permission", () => {
    // An actor who cannot see a field cannot coherently be asked to preserve
    // it, so it is unwritable whatever its own write permission says.
    expect([...unwritableKeys(FIELDS, viewer)].sort()).toEqual(["margin", "notes"]);
    expect([...unwritableKeys(FIELDS, FULL_FIELD_ACCESS)]).toEqual([]);
    // The public reader holds nothing — fail-closed by construction.
    expect([...unreadableKeys(FIELDS, PUBLIC_FIELD_ACCESS)]).toEqual(["margin"]);
  });

  it("🔒 AC 2 — a write CONTAINING an unwritable field is refused, never dropped", () => {
    const unwritable = unwritableKeys(FIELDS, viewer);

    const sent = validateFieldValue(FIELDS[2]!, "a new note", { unwritable });
    expect(sent).toEqual({ ok: false, messageKey: "field.not_writable" });

    // …and a write OMITTING it succeeds. Silently dropping the submitted value
    // is the tempting third answer and is forbidden: it is a lost update the
    // caller believes succeeded.
    expect(validateFieldValue(FIELDS[2]!, undefined, { unwritable })).toEqual({
      ok: true,
      omit: true,
    });
  });

  it("🔴 AC 3 — a partial update does not erase what the actor was never shown", () => {
    // The classic field-permission data-loss bug, in the two lines that cause
    // it: the client returns what it was given, and what it was given had the
    // unreadable field removed.
    const stored = { headline: "Old", margin: 4200, notes: "confidential" };
    const withheld = unwritableKeys(FIELDS, viewer);
    const asSent = redactUnreadable(stored, unreadableKeys(FIELDS, viewer));
    expect(asSent.margin).toBeUndefined();

    // What the engine produced from the submitted record — margin absent.
    const validated = { headline: "New" };
    const toStore = preserveWithheld(validated, stored, withheld);

    expect(toStore).toEqual({ headline: "New", margin: 4200, notes: "confidential" });
  });

  it("a withheld key the record never held stays absent", () => {
    // The other direction of `preserveWithheld`: carrying forward a key that
    // was not there would invent a value, and `undefined` in a JSON column is
    // not the same as an absent key.
    const toStore = preserveWithheld({ headline: "New" }, { headline: "Old" }, new Set(["margin"]));
    expect("margin" in toStore).toBe(false);
  });

  it("🔒 AC 5 — a field naming a permission no grant reaches is refused", () => {
    // Well-formed but unreachable: `instance.config` exists and is
    // developer-tier, but the point is the shape — a permission no capability
    // expands to refuses everybody, and the field is then indistinguishable
    // from a broken one.
    expect(() =>
      assertFieldPermissionsGrantable([{ key: "margin", readPermission: "orders.view" }]),
    ).not.toThrow();

    let thrown: unknown;
    try {
      assertFieldPermissionsGrantable([{ key: "margin", readPermission: "not_a_resource.view" }]);
    } catch (error) {
      thrown = error;
    }
    expect(JSON.stringify(thrown)).toContain("field.permission_unknown");

    // A malformed one is refused too — a value that is not a permission at all
    // would otherwise be stored and silently never match.
    expect(() =>
      assertFieldPermissionsGrantable([{ key: "margin", writePermission: "nonsense" }]),
    ).toThrow();
  });

  it("🔒 AC 4 — nothing here ever reports WHICH permission would grant access", () => {
    // The metadata document omits an unreadable field and flags an unwritable
    // one; it never names the permission. Asserted on the module's own surface:
    // no function here returns a permission string to a caller.
    const redacted = redactUnreadable({ margin: 1 }, unreadableKeys(FIELDS, viewer));
    expect(JSON.stringify(redacted)).not.toContain("orders.view");
    const refusal = validateFieldValue(FIELDS[1]!, "x", {
      unwritable: unwritableKeys(FIELDS, viewer),
    });
    expect(JSON.stringify(refusal)).not.toContain("orders.view");
  });
});

describe("🔒 AC 6 — enforcement lives in ONE place per direction", () => {
  const files = sourceFiles(SRC).map((path) => ({
    name: relative(SRC, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
  }));

  /**
   * The read direction is `redactUnreadable`, and the write direction is the
   * engine's `unwritable` check. Two shapes count as reaching for the
   * mechanism: reading a field's `.readPermission`/`.writePermission` off a
   * value, and calling one of the module's own resolvers. Both are how a second
   * gate begins, and the failure of a forgotten READ check is a disclosure that
   * returns 200.
   *
   * A DECLARATION is not a gate, which is why the pattern requires the dot: an
   * interface property and a JSON-schema key describe the column, and listing
   * every file that mentions it would make this register a table of contents
   * rather than a rule.
   *
   * Keyed by path with the reason, and the ratchet below fails an entry whose
   * file stopped reaching for it, so the register empties itself.
   */
  const REACHES_FOR_IT =
    /\.(?:read|write)Permission\b|\b(?:unreadableKeys|unwritableKeys|redactUnreadable|preserveWithheld)\s*\(/;

  const MAY_REACH_FOR_IT: Readonly<Record<string, string>> = {
    "services/fields/permission.ts":
      "the module itself: it computes both sets and owns `redactUnreadable`, which IS the read gate",
    // Keyed on the kernel's `fields/metadata.service.ts` until M76 T76.2 (#1288)
    // moved the content-type metadata, the one that reads a field's
    // permission, to the content unit that serves it.
    "services/content/field-metadata.service.ts":
      "the metadata emitter, which omits an unreadable field and flags an unwritable one (AC 4); it derives a DOCUMENT, it does not gate a stored value",
    "services/content/entry-mappers.ts":
      "the read gate's one module: `toEntryDTO` applies `redactUnreadable` to the entry and to every composition block, and `redactEntryData` to the data an entry read sends without a whole entry (the effective view, a past version)",
    "services/content/entry-field-access.ts":
      "the one place a content type's withheld set is computed, so every entry response reaches the same verdict",
    "services/content/field-validation.ts":
      "AC 3's carry-forward: it preserves what the actor could not write, which is the write gate's other half and must sit where the record is assembled",
    // 🔴 This reason used to be keyed on `content-read.service.ts`, where the
    // four lines lived inline. #933 moved them into their own module so the two
    // saved-search callers could share the derivation, and BOTH halves of this
    // registry noticed: the new file as an undeclared offender, and the old
    // entry as an exemption for code that had left. An exemption describing
    // its neighbour is the #845/#850/#920 shape; here it would have described
    // its own past.
    "services/content/filters/allowed-fields.ts":
      "AC 8 — narrows the FILTER vocabulary, which is a different leak from reading the value (a filter on an unreadable field is an ORACLE) and has to come from the same source",
    "services/content/content-type-admin.service.ts":
      "the write-time guard (AC 5): it validates the DECLARATION being stored and never a value",
    "services/content/mappers.ts":
      "the admin content-type DTO, which reports the DECLARATION back to whoever wrote it",
  };

  it("🔴 no second gate reads a field's permission and acts on it", () => {
    const offenders = files
      .filter(({ name, text }) => REACHES_FOR_IT.test(text) && !MAY_REACH_FOR_IT[name])
      .map(({ name }) => name);

    expect(
      offenders,
      "these read a field's read/writePermission. Enforcement belongs in exactly two places — " +
        "`redactUnreadable` for reads and the engine's `unwritable` check for writes — because a " +
        "second gate is a place to forget, and a forgotten READ check returns 200 with the value " +
        "in it. If the file legitimately derives rather than gates, record it in " +
        "MAY_REACH_FOR_IT with that reason:\n  " +
        offenders.join("\n  "),
    ).toEqual([]);
  });

  it("every exemption names a file that still touches the property, and says why", () => {
    const byName = new Map(files.map((file) => [file.name, file.text]));
    for (const [name, reason] of Object.entries(MAY_REACH_FOR_IT)) {
      expect(byName.has(name), `${name} no longer exists — delete the exemption`).toBe(true);
      expect(
        REACHES_FOR_IT.test(byName.get(name) ?? ""),
        `${name} no longer touches a field permission — delete the exemption`,
      ).toBe(true);
      expect(reason.length, `${name} must say WHY it is allowed to`).toBeGreaterThan(30);
    }
  });

  it("the corpus is real, and the two gates are where they are claimed to be", () => {
    expect(files.length).toBeGreaterThan(400);
    const gate = files.find((file) => file.name === "services/fields/permission.ts");
    expect(gate?.text).toContain("export function redactUnreadable");
    const engine = files.find((file) => file.name === "services/fields/validate.ts");
    expect(engine?.text, "the write gate is the engine's `unwritable` check").toContain(
      "context.unwritable?.has(spec.key)",
    );
  });
});
