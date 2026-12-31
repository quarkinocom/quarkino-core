import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every read of an asset BY ID, classified — and the untrusted ones guarded
 * (#910, #898).
 *
 * Two doors let an untrusted caller name an asset id and have the system write
 * a relationship to it: a form submission's FILE value and a UGC comment's
 * attachment. Each checked something different, and neither checked enough — a
 * form checked EXISTENCE, which is not a permission, and a comment checked an
 * ownership expression with two conditional operands, each of which was a hole.
 * They are one rule now (`src/services/media/asset-intent.ts`).
 *
 * The rule is the easy half. The hard half is that a THIRD door can be added
 * next month by someone who has never read either issue, and nothing would say
 * so — which is what this registry is for. It sweeps every call to
 * `findAssetById`/`findAssetsByIds`/`findPicturesByIds`/`findAssetByIdForOrg` outside the
 * repository, attributes it to the function that makes it, and fails closed: a
 * call site that is not classified here fails the suite, naming itself.
 *
 * 🔴 `findAssetByIdForOrg` is in that list because of how it nearly was not.
 * #1093 narrowed shipping's two references to the instance's own rows and moved
 * them onto a scoped sibling — a strict improvement — and this sweep responded
 * by reporting three classified sites as GONE, because the regex knew the
 * unscoped reader's name and not the scoped one's. Deleting those rows would
 * have been the obvious reading and exactly wrong: the reads still happen, and
 * a census that follows the function NAME rather than the act goes blind every
 * time somebody writes a better version of the function.
 *
 * 🔴 The classification is a judgement and it is written down as prose, not as
 * a boolean, because the interesting entries are the ones that are NOT guarded
 * and had to say why. Two of them were doors nobody had reported — the offline
 * payment receipt and the public profile avatar — and they were recorded as
 * `unguarded` with their issue numbers rather than quietly filed under
 * "internal", which is what a registry with three honest states buys over one
 * with two.
 *
 * The avatar is `guarded` since #1092 (W8.3), and it is guarded by a DIFFERENT
 * rule — ownership-or-public, not intent — which is the second thing the three
 * states buy: `guarded` is a claim about the door, not about which key opens it,
 * and each door is entitled to the rule its own traffic needs. The receipt is
 * still open, as #1091.
 */

type Trust =
  /** An untrusted caller names the id; the shared rule must run here. */
  | "guarded"
  /** An untrusted caller names the id and the rule does NOT run yet. Needs an issue. */
  | "unguarded"
  /** The id came from a row this system wrote, or from an operator with media access. */
  | "internal";

interface Classification {
  trust: Trust;
  reason: string;
  /**
   * The predicate a `guarded` site runs, if it is not the shared intent rule.
   *
   * 🔴 The row names it and the rule below asserts the site CALLS it, which is
   * stricter than the boolean this replaced: "guarded" used to mean only
   * "mentions `assetReferenceRefusal`", so a door protected by something else
   * had nowhere honest to sit — it was either mis-declared or demoted to
   * `unguarded`, and neither is true. A door is entitled to the rule its own
   * traffic needs; what it is not entitled to is not saying which.
   */
  rule?: string;
}

const ASSET_READS: Record<string, Classification> = {
  "src/services/catalog/catalog-read.service.ts::productImagesOf": {
    trust: "internal",
    reason:
      "the featured image ids are read off product rows the caller already loaded (a buyer's own " +
      "order lines, a published card); it reads what their addresses are made of, a private file has none, and no id comes off a request",
  },
  "src/services/content/entry-listing.ts::listedEntriesOf": {
    trust: "internal",
    reason:
      "the asset ids are the featured and social images of entries the caller's own query already proved " +
      "readable, read inside each entry's organisation; no id comes off a request (F-432)",
  },
  "src/services/form/form-submission.service.ts::submitForm": {
    trust: "guarded",
    reason:
      "a FILE value on an unauthenticated submission — the id comes straight off the request (#910)",
  },
  "src/services/form/form-submission-admin.service.ts::toDetail": {
    trust: "internal",
    reason:
      "resolves the assets a stored lead's FILE answers name, narrowed to the lead's organisation; " +
      "the ids come from the row the submit flow wrote after `assetReferenceRefusal`, never a request (F-222)",
  },
  "src/services/form/form-submission-admin.service.ts::openSubmissionFile": {
    trust: "internal",
    reason:
      "the operator names a LEAD and an asset id, and the id is accepted only if it is one of that " +
      "lead's own FILE answers, in the operator's organisation, before anything is read (F-222)",
  },
  "src/services/ugc/ugc-post.service.ts::resolveAttachment": {
    trust: "guarded",
    reason: "a comment's attachmentAssetId, from a member or a guest (#898)",
  },
  "src/services/order/claim/claim.service.ts::assertEvidenceIsCitable": {
    trust: "guarded",
    reason:
      "the evidence ids a customer cites when raising a return — the request names them, and " +
      "before #1022 they were counted and discarded rather than resolved",
  },

  "src/services/payments/payment-receipt.service.ts::submitReceipt": {
    trust: "guarded",
    reason:
      "a payer names receiptAssetId, for an order's payment or any other kind's — guarded since " +
      "#1091, and the third of the three doors this census found. It checked EXISTENCE only, so " +
      "any asset id in the instance could be attached to a payment as its proof and shown to " +
      "the operator confirming the transfer. It could not be fixed when it was found, because " +
      "the receipt had no upload endpoint of its own to stamp an intent at: the check alone " +
      "would have refused every receipt rather than accepting a borrowed one. The upload doors " +
      "(`POST /checkout/{orderId}/offline-payment/receipt/upload`, " +
      "`POST /me/payments/{id}/receipt/upload`) stamp it. One message for all four reasons — a " +
      "refusal that told them apart would be an oracle for which ids exist, on an endpoint a " +
      "guest can reach. The site was `checkout/offline-payment.service.ts::" +
      "submitOrderPaymentReceipt` until M81 T81.8, when the order's claim became a call to " +
      "this one with the order's own upload intent",
  },
  "src/controllers/payments/offline-payment.controller.ts::getTransactionReceipt": {
    trust: "internal",
    reason:
      "the operator names a PAYMENT, and the asset is the one that payment's row stores as its " +
      "receipt, read only after the service decided this operator may review that payment " +
      "(M81 T81.8). No request names an asset id here",
  },
  "src/services/ugc/ugc-profile.service.ts::putMyProfile": {
    trust: "guarded",
    reason:
      "a member names avatarAssetId — guarded since #1092 (W8.3), by OWNERSHIP-or-public rather " +
      "than by the intent rule: an avatar is chosen from a library the member browses, not " +
      "uploaded for one reference, so `mayReferenceAsset` would refuse the ordinary case. One " +
      "message for every reason, on this module's own precedent",
    rule: "mayBeAnAvatar",
  },

  "src/services/chat-bots/media.ts::mediaFileFor": {
    trust: "internal",
    reason:
      "the asset a chat message carries (`ChatChannelMessage.media`, M81 T81.15), which no " +
      "template sets: the id is put there by the code that composes the message, and that code " +
      "decided who may be sent the file. No request reaches this with an id; the bytes are " +
      "refused unless the scan cleared them (M81 T81.16)",
  },
  "src/services/case/case-document.service.ts::redeemDownloadToken": {
    trust: "internal",
    reason: "resolves the asset of a CaseDocument row this system wrote; the id is never a request",
  },
  "src/services/content/content-read.service.ts::assetMap": {
    trust: "internal",
    reason:
      "a read that resolves ids already stored on entries. It was `buildPublicEntry`'s until " +
      "#1140 moved it out, so a LIST resolves its whole page's assets in one query instead of " +
      "one per row — the ids are the same ones, collected from the entries being rendered, and " +
      "no caller names one.",
  },
  "src/services/content/album-download.service.ts::resolveAlbumDownload": {
    trust: "internal",
    reason: "the id is a member of the album being streamed, checked against it",
  },
  "src/services/order/download-library.service.ts::resolveAsset": {
    trust: "internal",
    reason: "resolves the asset an entitlement already names",
  },
  "src/services/invoice/render.service.ts::loadBranding": {
    trust: "internal",
    reason: "the shop logo, from settings an operator wrote",
  },
  "src/services/seo/site-jsonld.service.ts::buildSiteJsonLd": {
    trust: "internal",
    reason: "the shop logo, from settings an operator wrote",
  },
  "src/services/settings/settings.service.ts::getPublicSettings": {
    trust: "internal",
    reason: "resolves ids an operator stored in settings",
  },
  "src/services/privacy/export-records.ts::buildRecordSections": {
    trust: "internal",
    reason:
      "names the files a person sent with their own returns, resolved from attachment rows this " +
      "system wrote — the ids are never a request (#1022)",
  },
  "src/services/media/media.service.ts::getMedia": {
    trust: "internal",
    // It read "the media library's own read, behind the media permission", and
    // the permission was the whole of it: an operator in one organisation read
    // another's asset by id through it (#1111). The admin by-id handlers read
    // `getMediaInOrganization` now; what reaches this is an id the system gave.
    reason:
      "an asset id this system handed out — a customer's own case document on delete, an " +
      "upload grant's asset; the admin by-id read is `getMediaInOrganization`",
  },
  "src/services/media/media.service.ts::setPoster": {
    trust: "internal",
    reason:
      "an operator with media access naming an image as a video's poster (#1129), read in the " +
      "organisation they act in. It writes a relationship, so what it checks is stated: an IMAGE, " +
      "the video's privacy, and the database's trigger holds the same after the write",
  },
  "src/services/inventory/option-media.service.ts::loadOptionMedia": {
    trust: "internal",
    reason:
      "resolves the images of a product's option values from attachment rows this system wrote " +
      "(#1347); the id is never a request, and a private or non-image asset is left out",
  },
  "src/services/inventory/option-media.service.ts::assertImages": {
    trust: "internal",
    reason:
      "an operator with `inventory.config` naming images for a product's option value (#1347). " +
      "Each is held to the PRODUCT's organisation, read and compared after, and must be a public " +
      "IMAGE: the rule the product's own gallery field holds its assets to, plus privacy, " +
      "because a storefront serves it",
  },
  "src/services/media/posters.ts::withPosters": {
    trust: "internal",
    reason:
      "resolves the poster ids stored on assets the caller already read; the id is never a request",
  },
  "src/services/media/media.service.ts::getMediaInOrganization": {
    trust: "internal",
    reason:
      "an operator with media access naming an asset by id, narrowed to the organisation they " +
      "act in — the media list's own scope (#1111)",
  },
  // 🔴 Three rows stood here for a menu icon, a term image and an IMAGE setting,
  // each `internal` with a reason about the operator's capability — "they can
  // read the library anyway" among them, which was false across organisations
  // because the library LIST is organisation-scoped. The capability said who
  // could name an asset; nothing said whose. They resolve through the two rows
  // below now (#1112), with shipping's, whose file this used to be (#1093).
  "src/services/organization/instance-references.ts::findInstanceAsset": {
    trust: "internal",
    reason:
      "an asset an INSTANCE-WIDE record names — a shipping method's image (#911, #1093), a " +
      "menu icon, a term image, an instance IMAGE setting (#1112). An operator names the id; " +
      "the read is narrowed to the ROOT organisation, because a reference may not point from " +
      "a wider scope into a narrower one",
  },
  "src/services/organization/instance-references.ts::findAssetNameableBy": {
    trust: "internal",
    reason:
      "an asset a record OWNED BY one organisation names — a setting override (#1112): that " +
      "organisation's own asset or the instance's, never another organisation's",
  },
  "src/services/taxonomy/taxonomy-read.service.ts::picturesOf": {
    trust: "internal",
    reason: "the images stored on the terms a public tree lists; the id is never a request",
  },
  "src/services/menu/menu-read.service.ts::assemblePublicMenu": {
    trust: "internal",
    reason: "the icons stored on the items of a public menu; the id is never a request",
  },
  "src/services/cart/gift-packaging.service.ts::offeredGiftPackaging": {
    trust: "internal",
    reason: "the images stored on the packaging a shop offers; the id is never a request",
  },
  "src/controllers/media/media.controller.ts::streamAsset": {
    trust: "internal",
    reason:
      "the public proxy resolves the id in the URL and refuses a private asset there; it writes " +
      "no relationship, which is what this registry is about",
  },
};

const SRC = join(process.cwd(), "src");
const READ_CALL =
  /\b(findAssetById|findAssetsByIds|findPicturesByIds|findAssetByIdForOrg|findAssetsByIdsForOrg)\s*\(/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "generated" ? [] : walk(full);
    return full.endsWith(".ts") && !full.endsWith(".test.ts") ? [full] : [];
  });
}

const DECLARATION =
  /^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|(?:const|let)\s+(\w+)\s*(?::[^=]+)?=)/;

/**
 * The function a call site belongs to: the nearest COLUMN-ZERO declaration
 * above it.
 *
 * 🔴 A brace-depth walk was written first, because "the nearest declaration
 * above" is obviously wrong for a helper declared further down the file. It was
 * measured against this file's own grep — twenty call sites — and it returned
 * `null` for SEVEN of them, including `resolveAttachment`, which is one of the
 * two the registry exists to guard. Every one of those was then skipped
 * silently, and the suite passed. Depth accounting over TypeScript drifts on
 * object literals, generics and braces inside strings, and when it drifts it
 * does not fail — it carries a stale name or none at all.
 *
 * The backward scan is cruder and was RIGHT for all twenty, checked one by one
 * against the file. Its weakness is documented rather than fixed: a call inside
 * a helper declared below its caller would be attributed to the caller. The
 * one-read-per-function invariant below is what covers the gap that leaves —
 * a second read added to an already-classified function fails the suite even
 * though its key is unchanged.
 */
function siteFor(file: string, lines: string[], index: number): string | null {
  for (let i = index; i >= 0; i -= 1) {
    const match = DECLARATION.exec(lines[i] ?? "");
    const name = match?.[1] ?? match?.[2];
    if (name) return `${relative(process.cwd(), file)}::${name}`;
  }
  return null;
}

const unattributed: string[] = [];

function sweep(): Map<string, { file: string; line: number }[]> {
  const found = new Map<string, { file: string; line: number }[]>();
  for (const file of walk(SRC)) {
    if (file.endsWith(join("repositories", "media", "asset.repository.ts"))) continue;
    const lines = readFileSync(file, "utf8").split("\n");
    for (const [index, line] of lines.entries()) {
      if (!READ_CALL.test(line) || line.trim().startsWith("*")) continue;
      // The import statement itself is not a call site.
      if (/^\s*(import|\})/.test(line) && line.includes("from")) continue;
      const key = siteFor(file, lines, index);
      // An unattributed site is a FAILURE, asserted below, never a skip: the
      // first version of this sweep skipped them and measured two thirds of
      // the instance while reporting a clean one.
      unattributed.push(...(key ? [] : [`${relative(process.cwd(), file)}:${index + 1}`]));
      if (!key) continue;
      found.set(key, [...(found.get(key) ?? []), { file, line: index + 1 }]);
    }
  }
  return found;
}

describe("every asset read by id is classified, and the untrusted ones are guarded", () => {
  const sites = sweep();

  it("the sweep found something — the scanner, before the verdict", () => {
    // Without this, a regex that stopped matching would make every assertion
    // below vacuously true and the registry would report a clean instance with
    // nothing in it.
    expect(sites.size, "the sweep matched no asset read at all").toBeGreaterThan(10);
  });

  it("classifies every call site, and the registry names no site that is gone", () => {
    const swept = [...sites.keys()].sort();
    const declared = Object.keys(ASSET_READS).sort();
    expect(
      swept.filter((key) => !(key in ASSET_READS)),
      "a new asset read by id. Classify it above: `guarded` if an untrusted caller names the " +
        "id (then call assetReferenceRefusal), `unguarded` with an issue number if it is a door " +
        "nobody has closed yet, `internal` with the reason the id is trusted",
    ).toEqual([]);
    expect(
      declared.filter((key) => !sites.has(key)),
      "the registry names a call site that no longer exists — delete the row, or the next " +
        "reader will think it is still covered",
    ).toEqual([]);
  });

  it("attributes every call site to a function — an unattributed one is not a skip", () => {
    expect(
      unattributed,
      "a call site the sweep could not place; it would be measured by nobody",
    ).toEqual([]);
  });

  it("classifies ONE read per function, so a second read cannot hide behind a known key", () => {
    // The gap the backward-scan attribution leaves: a new read added inside a
    // function this registry already names would not change the key. It changes
    // the COUNT, and the count is pinned here with its members named, which is
    // what makes the failure readable rather than a number going up.
    const doubled = [...sites.entries()]
      .filter(([, hits]) => hits.length > 1)
      .map(([key, hits]) => `${key} (${hits.map((h) => h.line).join(", ")})`);
    expect(
      doubled,
      "a classified function now reads an asset twice. Split it, or say here which read is which",
    ).toEqual([]);
  });

  it("every `guarded` site actually runs the rule its row names", () => {
    const guarded = Object.entries(ASSET_READS).filter(([, v]) => v.trust === "guarded");
    expect(guarded.length, "the guard on the guard: no guarded site left to check").toBeGreaterThan(
      0,
    );
    // Non-vacuity of the DEFAULT, separately: if every row named its own rule
    // the shared one would be unasserted here and nobody would notice.
    expect(
      guarded.filter(([, v]) => v.rule === undefined).length,
      "no site is declared to run the SHARED rule any more — either that is a real regression, " +
        "or this assertion has stopped measuring anything",
    ).toBeGreaterThan(0);
    for (const [key, { rule }] of guarded) {
      const [file] = key.split("::");
      const source = readFileSync(join(process.cwd(), file ?? ""), "utf8");
      expect
        .soft(source, `${key} is classified guarded and never calls ${rule ?? "the shared rule"}`)
        .toContain(`${rule ?? "assetReferenceRefusal"}(`);
    }
  });

  it("every `unguarded` site names the issue that tracks it", () => {
    // An unguarded door with no issue is a finding that stops being read the
    // moment this file is skimmed. Both of these were found by the sweep rather
    // than reported, which is exactly why the state exists.
    for (const [key, { trust, reason }] of Object.entries(ASSET_READS)) {
      if (trust !== "unguarded") continue;
      expect.soft(reason, `${key} is unguarded and names no issue`).toMatch(/#\d+/);
    }
  });

  it("every classification says WHY, in a sentence", () => {
    for (const [key, { reason }] of Object.entries(ASSET_READS)) {
      expect
        .soft(reason.length, `${key} needs a reason a reader can disagree with`)
        .toBeGreaterThan(30);
    }
  });
});
