import { describe, expect, it } from "vitest";
import build from "fast-json-stringify";
import {
  UGC_MAX_NESTING_DEPTH,
  normalizeUgcConfig,
  readUgcConfig,
} from "../../src/models/content/content-relations.config.js";
import { publicCommentListSchema } from "../../src/models/ugc/ugc.schemas.js";
import { enConfig } from "../../src/modules/content/messages/en/config.js";
import { faConfig } from "../../src/modules/content/messages/fa/config.js";

/**
 * `publicCommentListSchema` unrolls the reply tree to a finite depth, which is
 * only safe while that depth is the depth the config can actually reach. Four
 * places encode the same number — the schema, the write validator, the
 * tolerant read, and the two locale messages that quote the range to the
 * caller — and nothing else makes them agree.
 *
 * The first test is the one that matters: it serialises a thread nested to the
 * ceiling and asserts the deepest reply survives. Counting the schema's levels
 * would pass against a schema that unrolls the right number of the wrong
 * thing; round-tripping a real payload through the real serialiser cannot.
 */

/** A comment nested `depth` levels deep (depth 1 = the root alone). */
function threadOfDepth(depth: number): Record<string, unknown> {
  const item: Record<string, unknown> = {
    id: `d${depth}`,
    kind: "COMMENT",
    rating: null,
    title: null,
    bodyHtml: `<p>level ${depth}</p>`,
    bodyFormat: "plain",
    authorName: null,
    authorCompany: null,
    authorCountry: null,
    authorWebsite: null,
    isOfficial: false,
    likeCount: 0,
    dislikeCount: 0,
    myReaction: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    editedAt: null,
  };
  if (depth > 1) item.replies = [threadOfDepth(depth - 1)];
  return item;
}

/** Walk `replies` down the serialised payload and report how deep it went. */
function depthOf(item: Record<string, unknown> | undefined): number {
  if (!item) return 0;
  const replies = item.replies as Record<string, unknown>[] | undefined;
  if (!replies || replies.length === 0) return 1;
  return 1 + depthOf(replies[0]);
}

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const toAscii = (s: string) => s.replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d)));

describe("UGC reply nesting — the schema's depth is the config's ceiling", () => {
  it("serialises a thread nested to the ceiling without losing the deepest reply", () => {
    const serialise = build(publicCommentListSchema as unknown as Parameters<typeof build>[0]);
    const payload = {
      items: [threadOfDepth(UGC_MAX_NESTING_DEPTH)],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    const out = JSON.parse(serialise(payload)) as {
      items: Record<string, unknown>[];
    };

    expect(depthOf(out.items[0])).toBe(UGC_MAX_NESTING_DEPTH);
    // …and the body at the bottom is the real one, not an empty husk.
    let deepest = out.items[0] as Record<string, unknown>;
    while (deepest.replies) {
      deepest = (deepest.replies as Record<string, unknown>[])[0] as Record<string, unknown>;
    }
    expect(deepest.bodyHtml).toBe("<p>level 1</p>");
  });

  it("stops unrolling at the ceiling — a deeper thread is truncated, not passed through", () => {
    const serialise = build(publicCommentListSchema as unknown as Parameters<typeof build>[0]);
    const payload = {
      items: [threadOfDepth(UGC_MAX_NESTING_DEPTH + 1)],
      total: 1,
      page: 1,
      pageSize: 20,
    };

    const out = JSON.parse(serialise(payload)) as { items: Record<string, unknown>[] };

    // Proof the schema is closed at the bottom rather than open: if the schema
    // leaked `additionalProperties`, this would come back one level deeper.
    expect(depthOf(out.items[0])).toBe(UGC_MAX_NESTING_DEPTH);
  });

  it("the write validator refuses one past the ceiling and accepts the ceiling", () => {
    expect(normalizeUgcConfig({ enabled: true, maxDepth: UGC_MAX_NESTING_DEPTH }).maxDepth).toBe(
      UGC_MAX_NESTING_DEPTH,
    );
    let key: string | undefined;
    try {
      normalizeUgcConfig({ enabled: true, maxDepth: UGC_MAX_NESTING_DEPTH + 1 });
    } catch (err) {
      key = (err as { messageKey?: string }).messageKey;
    }
    expect(key).toBe("config.config_ugc_maxdepth_must_be_an");
  });

  it("the tolerant read clamps a stored value past the ceiling back to the default", () => {
    const atCeiling = readUgcConfig({ enabled: true, maxDepth: UGC_MAX_NESTING_DEPTH });
    expect(atCeiling.maxDepth).toBe(UGC_MAX_NESTING_DEPTH);

    const past = readUgcConfig({ enabled: true, maxDepth: UGC_MAX_NESTING_DEPTH + 1 });
    expect(past.maxDepth).toBeLessThanOrEqual(UGC_MAX_NESTING_DEPTH);
  });

  it("both locales still quote the ceiling the validator enforces", () => {
    const key = "config.config_ugc_maxdepth_must_be_an";
    for (const [locale, table] of [
      ["en", enConfig],
      ["fa", faConfig],
    ] as const) {
      const message = toAscii((table as Record<string, string>)[key] ?? "");
      expect(message, `${locale} is missing the key`).toBeTruthy();
      expect(message, `${locale} no longer quotes ${UGC_MAX_NESTING_DEPTH}`).toContain(
        String(UGC_MAX_NESTING_DEPTH),
      );
    }
  });
});
