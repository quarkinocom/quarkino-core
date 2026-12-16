import { describe, expect, it } from "vitest";
import {
  ASSET_INTENT_KIND,
  assetIntent,
  assetReferenceRefusal,
  formFieldIntent,
  mayReferenceAsset,
  ugcAttachmentIntent,
  type ReferenceableAsset,
} from "../../src/services/media/asset-intent.js";

/**
 * The four reasons a reference is refused, separately (#910, #898).
 *
 * The endpoints deliberately cannot tell these apart: a form gives ONE message
 * for every refusal so that it is not an oracle for which asset ids exist, and
 * the UGC door maps all of them onto its existing 403. That is the right answer
 * for an unauthenticated surface and it is the wrong one for a test — a
 * scenario that lets two reasons fire at once passes without saying which one
 * it measured. So the reasons are asserted HERE, where the rule is pure, and
 * the endpoint scenarios each change exactly one thing from their happy path.
 */

const OWNER = "usr_owner";
const asset = (over: Partial<ReferenceableAsset> = {}): ReferenceableAsset => ({
  uploadIntent: formFieldIntent("form_1", "cv"),
  uploadIntentUsedAt: null,
  createdById: OWNER,
  ...over,
});

describe("assetReferenceRefusal — one rule, four reasons", () => {
  it("accepts the reference the upload was made for", () => {
    expect(assetReferenceRefusal(asset(), formFieldIntent("form_1", "cv"), OWNER)).toBeNull();
    expect(mayReferenceAsset(asset(), formFieldIntent("form_1", "cv"), OWNER)).toBe(true);
  });

  it("`missing` — there is no such asset", () => {
    expect(assetReferenceRefusal(null, formFieldIntent("form_1", "cv"), OWNER)).toBe("missing");
    expect(assetReferenceRefusal(undefined, formFieldIntent("form_1", "cv"), OWNER)).toBe(
      "missing",
    );
  });

  it("`intent` — another form, another field, or none at all", () => {
    const expected = formFieldIntent("form_1", "cv");
    expect(assetReferenceRefusal(asset(), formFieldIntent("form_2", "cv"), OWNER)).toBe("intent");
    expect(assetReferenceRefusal(asset(), formFieldIntent("form_1", "passport"), OWNER)).toBe(
      "intent",
    );
    // The empty intent is what every upload that declares none carries — the
    // media library, a case document, an import. It matches nothing.
    expect(assetReferenceRefusal(asset({ uploadIntent: "" }), expected, OWNER)).toBe("intent");
    // And a UGC attachment is not a form file, however the ids line up.
    expect(
      assetReferenceRefusal(asset({ uploadIntent: ugcAttachmentIntent("e1") }), expected, OWNER),
    ).toBe("intent");
  });

  it("`spent` — it has been referenced once already", () => {
    expect(
      assetReferenceRefusal(
        asset({ uploadIntentUsedAt: new Date() }),
        formFieldIntent("form_1", "cv"),
        OWNER,
      ),
    ).toBe("spent");
  });

  it("`actor` — symmetric, and both directions were a hole (#898)", () => {
    const expected = formFieldIntent("form_1", "cv");
    // A guest referencing a member's upload: the old UGC expression skipped the
    // comparison entirely because a guest has no id.
    expect(assetReferenceRefusal(asset(), expected, null)).toBe("actor");
    // A member claiming an unowned upload: the old expression skipped it
    // because a guest's asset has no creator.
    expect(assetReferenceRefusal(asset({ createdById: null }), expected, "usr_other")).toBe(
      "actor",
    );
    // A second member: the one case that WAS refused, which is what made the
    // pair look covered.
    expect(assetReferenceRefusal(asset(), expected, "usr_other")).toBe("actor");
    // A guest referencing their own unowned upload still works — the endpoint
    // is unauthenticated by design (#910 AC5).
    expect(assetReferenceRefusal(asset({ createdById: null }), expected, null)).toBeNull();
  });

  it("reports the reasons in a fixed order, so one cannot mask another", () => {
    // Everything wrong at once. `missing` first because there is nothing to ask
    // the other questions of, then the intent, then the spend, then the actor.
    expect(assetReferenceRefusal(null, "x", null)).toBe("missing");
    expect(
      assetReferenceRefusal(
        asset({ uploadIntent: "other", uploadIntentUsedAt: new Date(), createdById: "z" }),
        formFieldIntent("form_1", "cv"),
        null,
      ),
    ).toBe("intent");
    expect(
      assetReferenceRefusal(
        asset({ uploadIntentUsedAt: new Date(), createdById: "z" }),
        formFieldIntent("form_1", "cv"),
        null,
      ),
    ).toBe("spent");
  });
});

describe("the intent strings themselves", () => {
  it("separate every form, field and entry from every other", () => {
    expect(formFieldIntent("f1", "cv")).not.toBe(formFieldIntent("f2", "cv"));
    expect(formFieldIntent("f1", "cv")).not.toBe(formFieldIntent("f1", "photo"));
    expect(ugcAttachmentIntent("e1")).not.toBe(ugcAttachmentIntent("e2"));
    expect(formFieldIntent("f1", "cv")).toContain(ASSET_INTENT_KIND.FormField);
  });

  it("refuse a part that would make the string ambiguous, rather than escaping it", () => {
    // Every part is a cuid or a machine key, so a separator in one is a
    // programming error. Refusing keeps the string unambiguous without anybody
    // having to trust that it is.
    expect(() => assetIntent(ASSET_INTENT_KIND.FormField, "f1:x", "cv")).toThrow();
    expect(() => assetIntent(ASSET_INTENT_KIND.FormField, "")).toThrow();
    expect(() => assetIntent(ASSET_INTENT_KIND.FormField)).toThrow();
  });

  it("🔴 cannot be confused across kinds by lining the parts up", () => {
    // The prefix is what makes `form_field:a:b` and `ugc_attachment:a` two
    // different strings even when a caller controls the parts.
    expect(formFieldIntent("a", "b")).not.toBe(assetIntent(ASSET_INTENT_KIND.UgcAttachment, "a"));
  });
});
