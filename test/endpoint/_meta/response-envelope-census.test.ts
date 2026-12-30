import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { readSchemaSource } from "../../helpers/schema-source.js";
import { layerDirs } from "../../helpers/source-layers.js";

/**
 * Where #1042 could happen again: a schema that describes an ENTITY and is also
 * declared as a top-level 2xx response.
 *
 * 🔴 Four membership-plan endpoints answered `500` on every success — two after
 * writing — because the route declared `planResponseSchema` (the plan) where the
 * controller sends `{ plan }`. fast-json-stringify raises on the missing
 * required properties, Fastify turns that into a 500, and the handler has
 * already returned. The LIST endpoints used the same schema as
 * `plans: { items: planResponseSchema }` and always worked, which is what
 * identified it: **one schema, two positions, and only one of them correct.**
 *
 * ## The two halves of the census, and why neither is enough alone
 *
 * **The probe decides.** `src/plugins/responseShapeProbe.plugin.ts` checks every
 * 2xx payload against its own route's declared `required` list before
 * serialisation, and fails the test that provoked a mismatch. It has no false
 * positives — it reads what was actually sent — and one blind spot: a route no
 * test exercises is invisible to it.
 *
 * **This file bounds that blind spot.** It is static, so it sees every route,
 * and it cannot tell a defect from a design: a route may legitimately answer the
 * bare entity. What it reports is the SHAPE that makes the mistake available —
 * a schema sitting in both positions — pinned by name, so a twelfth is read by
 * somebody rather than discovered by an operator.
 *
 * Neither is a substitute for the other, and saying which one decides matters:
 * a static census that FAILED on this shape would be asserting that no route may
 * answer an entity, which is not a rule anybody agreed to.
 *
 * ## What the shape is, mechanically
 *
 * A schema const that appears BOTH as `<2xx>: name,` in a route file AND nested
 * inside another schema — as `items: name` or as a property value. The nesting
 * is the evidence that it describes a thing rather than a response.
 */
const REPO_ROOT = process.cwd();

/**
 * Schemas that describe an entity and are also a top-level 2xx.
 *
 * 🔴 **What this list does and does not assert.** It asserts that the shape has
 * been SEEN — fourteen of them, on the day the census was written — not that
 * each was hand-verified correct. The instrument that verifies is the probe, and
 * its evidence is the endpoint suite running with `RESPONSE_SHAPE_PROBE=1` and
 * reporting no mismatch: every route in this list that a test exercises is
 * confirmed by that run, and one that no test exercises is confirmed by nothing.
 *
 * Writing it the other way round — "all fourteen were reviewed" — is the failure
 * this wave keeps finding in other people's guards: a claim the artefact cannot
 * support, which the next reader takes for coverage. The list's job is to make a
 * FIFTEENTH arrive as a decision rather than as a shape somebody added.
 *
 * Adding a row is cheap and is supposed to be: read the controller, confirm it
 * sends what the schema describes, and say so in the commit. Removing the
 * assertion is what would be expensive.
 */
const ENTITY_AS_RESPONSE: readonly string[] = [
  // The four that #922 added — not four new routes, but four schemas that did
  // not exist until their roots were closed. Each controller was read and each
  // sends the bare entity the schema describes:
  //   adminUgcPostSchema     — the three moderation writes return
  //                            `toAdminSummary(post)`, and the same schema is
  //                            the item of the detail's `thread`.
  //   adminUgcProfileSchema  — `moderateProfile` returns
  //                            `toProfileSummary(updated)`, and the same schema
  //                            is the item of the profile queue.
  //   caseDocumentSchema     — the document just uploaded (201) or just
  //                            reviewed (200), and the item of both document
  //                            lists.
  //   specSheetSchema        — one entry's spec sheet, and the `specs` section
  //                            of the composed page.
  "adminUgcPostSchema",
  // Division packs: the install and the uninstall answer the pack itself, 202, so the panel
  // redraws its card from the answer; the list's items are the same shape.
  "divisionPackSchema",
  "adminUgcProfileSchema",
  "bulkEstimateResponseSchema",
  "caseDocumentSchema",
  "channelResponseSchema",
  "composedWidgetSchema",
  "currencyResponseSchema",
  "eventResponseSchema",
  "ipBlockResponseSchema",
  "notFoundPathResponseSchema",
  "ownUgcPostSchema",
  // The three public readers. Each answers ONE thing addressed by its path —
  // an entry, a menu — and the same schema is the item of the list beside it,
  // which is the reuse working rather than the reuse failing.
  "publicEntrySchema",
  "publicMenuSchema",
  "redirectResponseSchema",
  // #182 C6: the requester's ticket, message and file. Each write answers the
  // one thing it made (a ticket opened or solved, a message sent, a file
  // uploaded) as the list or thread beside it shows it, so a client adds it
  // without a second read; the controllers send the mapper's view and nothing else.
  "requesterAttachmentSchema",
  "requesterMessageSchema",
  "requesterTicketSchema",
  "runReportResponseSchema",
  "savedViewResponseSchema",
  "shortLinkResponseSchema",
  "specSheetSchema",
  //   subscriberSchema       — one newsletter subscriber, and the item of the list; the read by id
  //                            answers the bare row, as the tax reads by id do (#20).
  "subscriberSchema",
  // #1470 D7: the tax desk's single reads. `GET /admin/tax/{classes,zones,rates}/{id}`
  // each answer the one row, and the same schema is the item of the list beside it;
  // the test asserts the body equals the list's row.
  "taxClassSchema",
  "taxRateSchema",
  "taxZoneSchema",
  // F-231: recording a step answers the node as the timeline read lists it, so a
  // panel adds it to the column without a second read.
  "timelineNodeSchema",
  // #183 D3: a widget visitor's conversation is answered bare by its read, its end and its
  // rating, and is the item of the visitor's list; the widget renders the same card from all.
  "visitorConversationSchema",
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".ts") ? [path] : [];
  });
}

/** Schema consts declared as a top-level 2xx response in a route file. */
function declaredAsResponse(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of layerDirs(REPO_ROOT, "routes").flatMap((dir) => walk(dir))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\b2\d\d:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*,/g)) {
      const name = match[1]!;
      const at = out.get(name) ?? [];
      const where = relative(REPO_ROOT, file);
      if (!at.includes(where)) at.push(where);
      out.set(name, at);
    }
  }
  return out;
}

/** Schema consts referenced from INSIDE another schema — as an item or a property. */
function nestedInAnother(): Set<string> {
  const out = new Set<string>();
  for (const file of layerDirs(REPO_ROOT, "models").flatMap((dir) => walk(dir))) {
    const text = readSchemaSource(file);
    for (const match of text.matchAll(/items:\s*([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) out.add(match[1]!);
    for (const match of text.matchAll(
      /^\s*[A-Za-z_$][A-Za-z0-9_$]*:\s*([A-Za-z_$][A-Za-z0-9_$]*),\s*$/gm,
    ))
      out.add(match[1]!);
  }
  return out;
}

describe("a schema that is both an entity and a response (#1042)", () => {
  const responses = declaredAsResponse();
  const nested = nestedInAnother();
  const dual = [...responses.keys()].filter((name) => nested.has(name)).sort();

  it("reads the corpus — 201 response schemas across the route files, measured 2026-09-18", () => {
    // Floors on BOTH readers. Either one silently matching nothing turns the
    // census below into an emptiness check over an empty set, which is the
    // failure this whole wave keeps finding in other people's guards.
    expect(responses.size, "the response-schema reader has collapsed").toBeGreaterThanOrEqual(180);
    expect(nested.size, "the nested-schema reader has collapsed").toBeGreaterThanOrEqual(80);
  });

  it("reports the schemas in both positions, and the list is the pinned one", () => {
    expect(
      dual,
      "A schema used as a collection ITEM and as a top-level 2xx describes a thing, not a " +
        "response — which is the shape #1042 had. This is not a defect on its own: a route may " +
        "answer the bare entity. It is a shape somebody has to have read. Check the controller, " +
        "confirm it sends what the schema describes, and add the name here.",
    ).toEqual([...ENTITY_AS_RESPONSE].sort());
  });

  it("names no schema that has stopped being either", () => {
    // The other direction, so the pin cannot outlive what it pins. A name left
    // here after its route changed reads as review and is a leftover.
    const stale = ENTITY_AS_RESPONSE.filter((name) => !dual.includes(name));
    expect(
      stale,
      `pinned schemas that are no longer in both positions:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it("no longer names the two schemas #1042 was about", () => {
    // `planResponseSchema` and `planCategoryResponseSchema` were in both
    // positions and were the defect. They are items only now; the envelopes are
    // what the routes declare. Asserted rather than assumed, because "we fixed
    // it" and "the shape is gone" are different claims.
    expect(dual).not.toContain("planResponseSchema");
    expect(dual).not.toContain("planCategoryResponseSchema");
    expect(responses.get("planEnvelopeSchema")).toBeDefined();
    expect(responses.get("planCategoryEnvelopeSchema")).toBeDefined();
  });
});
