import { copyBehaviour as layoutCopyBehaviour } from "../layout/copy-behaviour.js";
import type { CopyBehaviourDefinition, CopyDisposition } from "../layout/copy-behaviour.js";
import { SCHEMA_DIR, readSchemaSources } from "../../../data/models/schema-source.js";

/**
 * What a duplicate does with every model that hangs off an entry (M45 T45.1a,
 * D45.2).
 *
 * The Quark precedent is `PostReplicationService.fillFeaturesData`, which
 * delegates to one private method per feature — `imageFeature`,
 * `albumsFeature`, `specsFeature`, ten of them. It works, and it is invisible
 * to the milestone that adds the eleventh: a feature added without its method
 * is silently absent from every copy, with no error and no failing test.
 *
 * So the copier holds no list. The list is here, every model answering for
 * itself with its reason beside it, and
 * `test/unit/entry-copy-behaviour.test.ts` reads the models that actually point
 * at `entries` out of `prisma/schema/` and fails NAMING any that has not
 * answered. A milestone that adds a twelfth relation cannot forget by omission.
 *
 * ## Why this is not M46's file
 *
 * `layout/copy-behaviour.ts` answers the same question for the six models M46
 * added, and its own test refuses a declaration for anything outside M46's
 * range — deliberately, so the file cannot drift into a general registry that
 * a later milestone edits without M46 noticing. That is the right shape for a
 * milestone-owned declaration, and D45.2 keeps it: **what a copy does with a
 * model is declared by the milestone that owns the model.**
 *
 * This file is the other half — the entry-owned models that predate M46 — and
 * it DELEGATES rather than restates: {@link entryCopyBehaviour} asks M46 first,
 * so M46's answers are read, never copied. A model declared in both is a
 * duplicate the test refuses.
 */

export type { CopyBehaviourDefinition, CopyDisposition };

/**
 * The models this milestone declares for.
 *
 * `via` names the parent whose copy drags this one along — `Entry` where the
 * copier reaches the rows directly. The disposition vocabulary is M46's, and
 * shared on purpose: two words for "the copy points at the same rows" is how
 * two registries answering one question start to disagree.
 */
export const ENTRY_COPY_BEHAVIOUR = {
  EntryBlock: {
    copy: "clone",
    via: "Entry",
    reason:
      "the blocks ARE the body. A duplicate without them is an empty page wearing the title of a full one — the failure shape that looks complete and is not.",
  },
  EntryTerm: {
    copy: "clone",
    via: "Entry",
    reason:
      "classification travels with the piece: a duplicated article that lost its category is invisible to every listing the original appeared in.",
  },
  EntrySpec: {
    copy: "clone",
    via: "Entry",
    reason:
      "the spec sheet's shape — which form, which groups an author switched off. Cloning the values without it would restore answers to questions the copy is not asking.",
  },
  SpecValue: {
    copy: "clone",
    via: "EntrySpec",
    reason: "the answers themselves; cloned with the sheet that gives them meaning.",
  },
  EntryPrice: {
    copy: "clone",
    via: "Entry",
    reason:
      "authored per-currency prices are content the operator typed, not a derived figure — and a copy scope that excludes commerce turns this off explicitly rather than by forgetting it.",
  },
  EntryReference: {
    copy: "clone",
    via: "Entry",
    reason:
      "an edge DERIVED from `data`, reconciled by `syncEntryReferences` after the copy is written. Cloned in the sense that the copy ends up with the same edges — never by inserting rows, which would make the mirror and its source disagree.",
  },
  EntryFieldOrigin: {
    copy: "clone",
    via: "Entry",
    reason:
      "a copy of a machine-translated page is still machine-translated (M45 T45.2d). Dropping the markers would declare the copy human-reviewed the moment it was made, which is the one way to launder unreviewed machine output into a publishable state.",
  },
  ShortLink: {
    copy: "skip",
    via: "Entry",
    reason:
      "a short link is a code that may be PRINTED on packaging (M47 T47.2a), and it names one page. Cloning it would either duplicate a key — which the unique index refuses — or mint a second code nobody asked for and nobody has printed. The copy is a different page: if its content type opts into automatic minting it gets its own link at creation, and otherwise an operator makes one when they have something to share.",
  },
  MembershipPlan: {
    copy: "skip",
    via: "Entry",
    reason:
      "a plan POINTS AT a product to be priced by it (M48 T48.1a); it does not belong to it. Cloning would mint a second plan — with its own key, its own subscribers-to-be and the same entitlements — from an operator who asked only to duplicate a product page. Worse, the copy would be sellable immediately: a duplicated product is a draft, but a plan has no draft state, so the clone would be a live offer nobody wrote. The duplicate is a product with no plan until somebody deliberately prices it.",
  },
  EntryRelatedEntry: {
    copy: "skip",
    via: "Entry",
    reason:
      "a recommendation DERIVED from what readers saved (M66 T66.3), not a property of the entry. A duplicate has been saved by nobody, so copying the source's related list would attribute an audience's behaviour to a page that has had none \u2014 and the next scheduled run would delete the rows anyway, so they would be wrong and then absent.",
  },
  LinkCheckResult: {
    copy: "skip",
    via: "Entry",
    reason:
      "a finding about a URL found in the SOURCE at a moment in time (M65 T65.5) — this link answered 404 when this run asked. Cloning it would attach a past run's findings to a page that run never read, and the copy would show an operator broken links it was never checked for. The duplicate is checked by the next run, like any other entry.",
  },
  TranslationJob: {
    copy: "skip",
    via: "Entry",
    reason:
      "the record of a machine translation run against the SOURCE (M45 T45.2c) — what was asked for, what each field cost and why one failed. Cloning it would attribute a run that happened to a piece it never touched, and the copy has no translations of its own to explain.",
  },
  EntryVersion: {
    copy: "skip",
    via: "Entry",
    reason:
      "the source's history is the source's. A copy that inherited it would let a rollback restore a state this entry was never in, and would attribute another operator's edits to a row they never touched.",
  },
  DownloadGrant: {
    copy: "skip",
    via: "Entry",
    reason:
      "a named person's right to download a specific file. Copying it would hand a stranger's grant to a new entry — the one disposition here with a security consequence.",
  },
  EntryVisit: {
    copy: "skip",
    via: "Entry",
    reason:
      "reads of the ORIGINAL. A copy that inherited them would be a page claiming an audience it has never had — and the whole point of a duplicate is that it is a new page, which starts at nobody.",
  },
  EntryVisitDaily: {
    copy: "skip",
    via: "Entry",
    reason:
      "the folded form of the same reads. Skipped for the same reason and stated separately rather than implied: it is the row a report actually consumes, so inheriting it is the mistake that would show up as a number rather than as a missing feature.",
  },
  CollectionItem: {
    copy: "skip",
    via: "Entry",
    reason:
      "a curated rail is an EDITORIAL decision about a specific piece (M52 T52.2). A duplicate that inherited the placements would appear on the homepage the moment it was made — a draft nobody has written yet, in the slot an editor chose for something else, and appearing there because somebody pressed duplicate rather than because anybody decided it. The copy is placed when an editor places it.",
  },
  EntryPriceHistory: {
    copy: "skip",
    via: "Entry",
    reason:
      "what the ORIGINAL cost, day by day (M55 T55.1a). `EntryPrice` above is cloned because an authored price is content somebody typed; this is a measurement of that price over time, and the copy has not existed for any of the days it would inherit. Cloning would hand a page created this morning a six-month price chart, which is worse than an empty one — an operator would read a trend off a thing that never happened. The duplicate's series starts on the day it is first priced.",
  },
  UgcPost: {
    copy: "skip",
    via: "Entry",
    reason:
      "a review is about the piece it was written on. Cloning it would fabricate testimony, which is worse than losing it.",
  },
  UgcReaction: {
    copy: "skip",
    via: "Entry",
    reason:
      "somebody's rating of the ORIGINAL (M44 T44.2a). Cloning it would fabricate an opinion nobody gave about a piece nobody has seen — the same objection as the review above, and worse for being a number an operator would read as a score.",
  },
  CartLine: {
    copy: "skip",
    via: "Entry",
    reason: "a live basket belongs to a shopper, not to the product's editorial record.",
  },
  Reservation: {
    copy: "skip",
    via: "Entry",
    reason:
      "a held unit of real stock. A copy that duplicated reservations would promise inventory twice.",
  },
  OrderLine: {
    copy: "skip",
    via: "Entry",
    reason: "a sold line is a business record of something that happened; nothing copies it.",
  },
} as const satisfies Record<string, CopyBehaviourDefinition>;

export type EntryCopyBehaviourModel = keyof typeof ENTRY_COPY_BEHAVIOUR;

/**
 * Models the copier reaches WITHOUT a foreign key to `entries`.
 *
 * `Attachment` is polymorphic (`ownerType`/`ownerId`), so the schema scan that
 * patrols this registry cannot see it, and a declaration nobody checks is a
 * comment. It is listed separately so the test can assert both halves: every
 * scanned model has answered, and every extra listed here is one of these.
 */
export const POLYMORPHIC_COPY_BEHAVIOUR = {
  Attachment: {
    copy: "share",
    via: "Entry",
    reason:
      "an attachment names an asset the copy points at too. Duplicating the FILE would multiply storage for a gallery-heavy entry and give the operator two originals to keep in step; the rows are rebuilt from the copied `data` by the mirror, pointing at the same assets.",
  },
  UserRelation: {
    copy: "skip",
    via: "Entry",
    reason:
      "somebody's reading list (M44 T44.3a). A duplicate is not the thing they saved, and it is listed HERE rather than beside the entry-owned models because its target is polymorphic — the schema scan that patrols the other list cannot see it, and a declaration nobody checks is a comment.",
  },
  EntryFieldClaim: {
    copy: "skip",
    via: "Entry",
    reason:
      "a claim on a value that identifies ONE thing — a reference code. The copy is a different thing, so it takes no claim; its shared unique fields are regenerated or cleared instead (T45.1b).",
  },
} as const satisfies Record<string, CopyBehaviourDefinition>;

/**
 * The declaration for a model, from whichever milestone owns it.
 *
 * M46 is asked first, so its file stays the authority on its own models and
 * this one never restates an answer that could then drift.
 */
export function entryCopyBehaviour(model: string): CopyBehaviourDefinition | undefined {
  return (
    layoutCopyBehaviour(model) ??
    (Object.prototype.hasOwnProperty.call(ENTRY_COPY_BEHAVIOUR, model)
      ? ENTRY_COPY_BEHAVIOUR[model as EntryCopyBehaviourModel]
      : undefined) ??
    (Object.prototype.hasOwnProperty.call(POLYMORPHIC_COPY_BEHAVIOUR, model)
      ? POLYMORPHIC_COPY_BEHAVIOUR[model as keyof typeof POLYMORPHIC_COPY_BEHAVIOUR]
      : undefined)
  );
}

/**
 * Every model in the schema holding a foreign key to `entries`.
 *
 * Read from `prisma/schema/` rather than restated, for the reason M46
 * reads its own range from it: a list restated is a list that can disagree with
 * the thing it describes, and the disagreement is silent in exactly the
 * direction that loses data.
 */
export function modelsPointingAtEntry(schemaPath: string = SCHEMA_DIR): string[] {
  const source = readSchemaSources(schemaPath);
  const models = [...source.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)];
  const out: string[] = [];
  for (const [, name, body] of models) {
    if (name === "Entry") continue;
    // A RELATION FIELD with `fields: [...]` is the side that holds the column;
    // the back-relation on `Entry` has none, which is what keeps `User` — whose
    // only link is `entriesAuthored` — out of a set about entry-owned rows.
    if (/^\s*\w+\s+Entry(\?|\[\])?\s+@relation\([^)]*fields:\s*\[/m.test(body!)) {
      out.push(name!);
    }
  }
  return out;
}
