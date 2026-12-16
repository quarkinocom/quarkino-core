import { describe, expect, it } from "vitest";
import {
  normalizeContentTypeConfig,
  readContentTypeConfig,
} from "../../src/models/content/content-relations.config.js";
import { ValidationError } from "../../src/utils/app-error.js";
import { composeFirstParty } from "../helpers/composition.js";

// The messages are the units' (M76 D76.4): this file resolves them with no app.
await composeFirstParty();

// T14.1 — type-level relation config shape validation (pure).

describe("normalizeContentTypeConfig", () => {
  it("treats null/undefined/{} as an empty config", () => {
    expect(normalizeContentTypeConfig(null)).toEqual({});
    expect(normalizeContentTypeConfig(undefined)).toEqual({});
    expect(normalizeContentTypeConfig({})).toEqual({});
  });

  it("accepts a valid reverseRelations + inheritsFrom", () => {
    const config = normalizeContentTypeConfig({
      reverseRelations: [
        { key: "articles", fromTypeKey: "blog-post", fromFieldKey: "author", label: "Articles" },
      ],
      inheritsFrom: { fieldKey: "method" },
    });
    expect(config).toEqual({
      reverseRelations: [
        { key: "articles", fromTypeKey: "blog-post", fromFieldKey: "author", label: "Articles" },
      ],
      inheritsFrom: { fieldKey: "method" },
    });
  });

  it("normalizes inheritsFrom:null and trims keys", () => {
    expect(normalizeContentTypeConfig({ inheritsFrom: null })).toEqual({ inheritsFrom: null });
    expect(
      normalizeContentTypeConfig({
        reverseRelations: [{ key: " a ", fromTypeKey: " t ", fromFieldKey: " f " }],
      }),
    ).toEqual({ reverseRelations: [{ key: "a", fromTypeKey: "t", fromFieldKey: "f" }] });
  });

  it("rejects malformed shapes, naming the path each one failed at (#1099)", () => {
    expect(() => normalizeContentTypeConfig("nope")).toThrow(ValidationError);
    expect(() => normalizeContentTypeConfig({ reverseRelations: {} })).toThrow(ValidationError);
    expect(() => normalizeContentTypeConfig({ reverseRelations: [{ key: "a" }] })).toThrow(
      ValidationError,
    );
    expect(() =>
      normalizeContentTypeConfig({
        reverseRelations: [{ key: "bad key!", fromTypeKey: "t", fromFieldKey: "f" }],
      }),
    ).toThrow(ValidationError);
    expect(() => normalizeContentTypeConfig({ inheritsFrom: { nope: 1 } })).toThrow(
      ValidationError,
    );
    expect(() => normalizeContentTypeConfig({ inheritsFrom: 5 })).toThrow(ValidationError);
  });

  it("names the path inside the config, reaching inside arrays (#1099)", () => {
    /*
     * 🔴 #833 moved every per-FIELD config rejection to this envelope across
     * four surfaces and left the content-TYPE config behind. A
     * `BadRequestError` carries a message and no `details.fields`, so a panel
     * renders it as an unattached banner: the operator is told something about
     * their configuration without being told where.
     */
    try {
      normalizeContentTypeConfig({
        reverseRelations: [{ key: "bad key!", fromTypeKey: "t", fromFieldKey: "f" }],
      });
      expect.unreachable("a bad key must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).fields).toEqual({
        "config.reverseRelations[0].key": "config.reverse_relation_invalid_key",
      });
    }

    // …and inside a nested section's own array.
    try {
      normalizeContentTypeConfig({
        case: {
          enabled: true,
          statuses: ["draft"],
          initialStatus: "draft",
          requiredDocTypes: [{ key: "ok" }, { key: "BAD KEY" }],
        },
      });
      expect.unreachable("a bad doc-type key must be refused");
    } catch (error) {
      expect(Object.keys((error as ValidationError).fields)).toEqual([
        "config.case.requiredDocTypes[1].key",
      ]);
    }
  });

  it("reports every offending SECTION at once, not the first (#1099 AC3)", () => {
    /*
     * An operator edits a config as a whole. Told about one section, they fix
     * it, resubmit, and are told about the next — which is the experience this
     * replaces. Three broken sections, one response.
     */
    try {
      normalizeContentTypeConfig({
        inheritsFrom: 5,
        specFormKey: "Bad Key!",
        layout: "nope",
      });
      expect.unreachable("three broken sections must be refused");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect(Object.keys((error as ValidationError).fields).sort()).toEqual([
        "config.inheritsFrom",
        "config.layout",
        "config.specFormKey",
      ]);
    }
  });

  it("rejects duplicate reverse-relation keys", () => {
    expect(() =>
      normalizeContentTypeConfig({
        reverseRelations: [
          { key: "x", fromTypeKey: "t", fromFieldKey: "a" },
          { key: "x", fromTypeKey: "t", fromFieldKey: "b" },
        ],
      }),
    ).toThrow(ValidationError);
  });
});

describe("readContentTypeConfig (tolerant)", () => {
  it("returns {} for non-objects and never throws", () => {
    expect(readContentTypeConfig(null)).toEqual({});
    expect(readContentTypeConfig("x")).toEqual({});
    expect(readContentTypeConfig(42)).toEqual({});
  });

  it("drops malformed reverseRelations entries but keeps valid ones", () => {
    expect(
      readContentTypeConfig({
        reverseRelations: [
          { key: "ok", fromTypeKey: "t", fromFieldKey: "f" },
          { key: "bad" }, // missing fields — dropped
          "garbage",
        ],
        inheritsFrom: { fieldKey: "p" },
      }),
    ).toEqual({
      reverseRelations: [{ key: "ok", fromTypeKey: "t", fromFieldKey: "f" }],
      inheritsFrom: { fieldKey: "p" },
    });
  });
});
