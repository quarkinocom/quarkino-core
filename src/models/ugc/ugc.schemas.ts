import { defineListContract } from "../../utils/list-query.js";
import { actorSchema, paginationMetaProperties } from "../common.schemas.js";
import { UGC_FIELD_KEYS, UGC_MAX_NESTING_DEPTH } from "../content/content-relations.config.js";
import { REPORT_CALENDARS } from "../../services/reports/period.js";
import { namedSchema } from "../named-schema.js";

/** What the the caller's own posts list can be sorted and bounded by (#544 T544.4). */
export const ownUgcListContract = defineListContract({
  model: "UgcPost",
  sortable: { createdAt: "createdAt" },
  defaultSort: "-createdAt",
  dateRanges: ["createdAt", "updatedAt"],
  calendarAwareDates: [...REPORT_CALENDARS],
});

/** Request/response schemas for the UGC authoring surface (M24 T24.3). */

const identityProps = {
  authorName: { type: "string", maxLength: 200 },
  authorEmail: { type: "string", maxLength: 320 },
  authorMobile: { type: "string", maxLength: 40 },
  authorTel: { type: "string", maxLength: 40 },
  authorWebsite: { type: "string", maxLength: 500 },
  authorCompany: { type: "string", maxLength: 200 },
  authorCountry: { type: "string", maxLength: 100 },
} as const;

export const createCommentBodySchema = {
  type: "object",
  required: ["bodySource"],
  additionalProperties: false,
  properties: {
    bodySource: { type: "string", minLength: 1, maxLength: 20000 },
    bodyFormat: { type: "string", enum: ["plain", "markdown", "html"] },
    title: { type: "string", maxLength: 300 },
    rating: { type: "integer", minimum: 1, maximum: 100 },
    parentId: { type: "string" },
    isPrivate: { type: "boolean" },
    attachmentAssetId: { type: "string" },
    powPrefix: { type: "string" }, // optional proof-of-work (when ugc_pow_bits > 0)
    powSolution: { type: "string" },
    ...identityProps,
  },
} as const;

export const createReviewBodySchema = {
  type: "object",
  // A text or a rating: neither is refused here as it always was. A rating
  // with no text is the service's to judge, since it is a review only where
  // `reviews_rating_only` is on and the author is signed in.
  anyOf: [{ required: ["bodySource"] }, { required: ["rating"] }],
  additionalProperties: false,
  properties: {
    bodySource: {
      type: "string",
      minLength: 1,
      maxLength: 20000,
      description:
        "The review's text. Required, unless `reviews_rating_only` is on and a signed-in " +
        "customer sends only a `rating` (no `title`): that review is moderated as the type says, " +
        "as one with text is.",
    },
    bodyFormat: { type: "string", enum: ["plain", "markdown", "html"] },
    title: { type: "string", maxLength: 300 },
    rating: { type: "integer", minimum: 1, maximum: 100 },
    isPrivate: { type: "boolean" },
    attachmentAssetId: { type: "string" },
    powPrefix: { type: "string" }, // optional proof-of-work (when ugc_pow_bits > 0)
    powSolution: { type: "string" },
    ...identityProps,
  },
} as const;

export const editUgcBodySchema = {
  type: "object",
  required: ["bodySource"],
  additionalProperties: false,
  properties: {
    bodySource: { type: "string", minLength: 1, maxLength: 20000 },
    bodyFormat: { type: "string", enum: ["plain", "markdown", "html"] },
    title: { type: "string", maxLength: 300 },
  },
} as const;

export const ugcIdParamsSchema = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string" } },
} as const;

export const reactBodySchema = {
  type: "object",
  required: ["value"],
  additionalProperties: false,
  properties: { value: { type: "integer", enum: [1, -1, 0] } }, // like / dislike / clear
} as const;

export const reactionResultSchema = {
  type: "object",
  required: ["likeCount", "dislikeCount", "myReaction"],
  additionalProperties: false,
  properties: {
    likeCount: { type: "integer" },
    dislikeCount: { type: "integer" },
    myReaction: { type: "integer" },
  },
} as const;

export const reportBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: { reason: { type: "string", maxLength: 500 } },
} as const;

export const myUgcQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...ownUgcListContract.queryProperties,
    page: { type: "integer", minimum: 1 },
    pageSize: { type: "integer", minimum: 1, maximum: 100 },
  },
} as const;

/**
 * A post as returned to its own author — `toOwnDTO` in `ugc-post.service.ts`.
 *
 * The author's own view is deliberately WIDER than the public one: it carries
 * `bodySource` (the unrendered text, so an edit form can round-trip it),
 * `status` (masked — SPAM reads as PENDING) and `isPrivate`. It carries no
 * identity columns at all, because the author already knows who they are and
 * the row's `authorEmail`/`ip` exist for moderation, not for display.
 */
const ownUgcPostProps = {
  id: { type: "string" },
  kind: { type: "string" },
  entryId: { type: "string" },
  status: { type: "string" },
  rating: { type: ["integer", "null"] },
  title: { type: ["string", "null"] },
  bodySource: { type: "string" },
  bodyHtml: { type: "string" },
  bodyFormat: { type: "string" },
  isPrivate: { type: "boolean" },
  parentId: { type: ["string", "null"] },
  likeCount: { type: "integer" },
  dislikeCount: { type: "integer" },
  createdAt: { type: "string" },
  editedAt: { type: ["string", "null"] },
} as const;

export const ownUgcPostSchema = namedSchema("OwnUgcPost", {
  type: "object",
  properties: ownUgcPostProps,
} as const);

export const myUgcListSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  additionalProperties: false,
  properties: {
    items: { type: "array", items: ownUgcPostSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

// ---------------------------------------------------------------------
// The MODERATION surface (#922 W7.10)
//
// 🔴 All seven admin routes declared `{ type: "object", additionalProperties:
// true }` inline, so Fastify filtered nothing on the one surface in this
// codebase where a post row carries both `authorEmail` and a `userId` — an
// unfiltered root is what turns a mapper refactor into a disclosure. The
// property sets are read from `ugc-admin.service.ts`'s own mappers, not from
// one observed response: an array item's shape is invisible to a probe that
// records root keys, and the cases surface proved that the hard way.
// ---------------------------------------------------------------------

/** A post as the moderation queue and the moderation writes return it. */
const adminUgcPostProps = {
  id: { type: "string" },
  kind: { type: "string" },
  status: { type: "string" },
  entryId: { type: "string" },
  userId: { type: ["string", "null"] },
  // `authorName`/`authorEmail` below are the GUEST-supplied identity and are
  // both null for a member, so without this the queue named nobody on exactly
  // the posts whose author has an account (#545).
  author: actorSchema,
  parentId: { type: ["string", "null"] },
  rating: { type: ["integer", "null"] },
  title: { type: ["string", "null"] },
  bodySource: { type: ["string", "null"] },
  bodyHtml: { type: ["string", "null"] },
  isPrivate: { type: "boolean" },
  // The author made it private, so it cannot be made public here (F-074).
  authorPrivate: { type: "boolean" },
  isOfficial: { type: "boolean" },
  authorName: { type: ["string", "null"] },
  authorEmail: { type: ["string", "null"] },
  attachmentAssetId: { type: ["string", "null"] },
  likeCount: { type: "integer" },
  dislikeCount: { type: "integer" },
  reportCount: { type: "integer" },
  createdAt: { type: "string" },
  editedAt: { type: ["string", "null"] },
} as const;

export const adminUgcPostSchema = namedSchema("AdminUgcPost", {
  type: "object",
  properties: adminUgcPostProps,
} as const);

/** The queue item — the summary plus the entry title, resolved per page. */
export const adminUgcListSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    ...paginationMetaProperties,
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { ...adminUgcPostProps, entryTitle: { type: ["string", "null"] } },
      },
    },
  },
} as const;

/**
 * One post in full: its whole thread at any status, and the reports against it.
 *
 * `reports[].reporterId` is the reason this schema is worth writing carefully.
 * It is a real account id on a moderation surface, and it belongs here — but it
 * belongs here BECAUSE somebody wrote it down, which is precisely what an open
 * root removes the opportunity to do.
 */
export const adminUgcDetailSchema = {
  type: "object",
  properties: {
    ...adminUgcPostProps,
    entryTitle: { type: ["string", "null"] },
    thread: { type: "array", items: adminUgcPostSchema },
    reports: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          reporterId: { type: ["string", "null"] },
          reason: { type: ["string", "null"] },
          at: { type: "string" },
          resolvedAt: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;

/** A public profile as the moderation surface sees it. */
export const adminUgcProfileSchema = {
  type: "object",
  properties: {
    userId: { type: "string" },
    handle: { type: "string" },
    displayName: { type: ["string", "null"] },
    bio: { type: ["string", "null"] },
    avatarAssetId: { type: ["string", "null"] },
    isPublic: { type: "boolean" },
    profileStatus: { type: "string" },
    createdAt: { type: "string" },
  },
} as const;

export const adminUgcProfileListSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: adminUgcProfileSchema },
    ...paginationMetaProperties,
  },
} as const;

// ---------------------------------------------------------------------
// The PUBLIC read surface (#922 W7.10)
//
// `toPublicItem` in `ugc-read.service.ts` is the narrowest mapper in the UGC
// module, and its header says so: "a post's email/mobile/tel/ip and the
// author's user id never" leave that layer. That promise was enforced by the
// mapper alone — the route declared an open root, so anything a future mapper
// added would have gone out unremarked. These schemas restate it where the
// wire is actually cut.
// ---------------------------------------------------------------------

const publicUgcItemProps = {
  id: { type: "string" },
  kind: { type: "string" },
  rating: { type: ["integer", "null"] },
  title: { type: ["string", "null"] },
  bodyHtml: { type: "string" },
  bodyFormat: { type: "string" },
  authorName: { type: ["string", "null"] },
  authorCompany: { type: ["string", "null"] },
  authorCountry: { type: ["string", "null"] },
  authorWebsite: { type: ["string", "null"] },
  isOfficial: { type: "boolean" },
  likeCount: { type: "integer" },
  dislikeCount: { type: "integer" },
  myReaction: { type: "integer" },
  createdAt: { type: "string" },
  editedAt: { type: ["string", "null"] },
} as const;

/**
 * A comment with its reply tree, unrolled to the depth the config can reach.
 *
 * `nestThread` starts the root at depth 1 and recurses while `depth <
 * maxDepth`, and `maxDepth` is clamped to `UGC_MAX_NESTING_DEPTH` on both the
 * write and the read — so `UGC_MAX_NESTING_DEPTH` levels is not a guess, it is
 * the tree's ceiling. Unrolling rather than `$ref`-ing keeps the generated
 * OpenAPI self-contained: a recursive `$ref` serialises correctly but bundles
 * into a document whose reply shape no client generator can follow.
 */
function nestedPublicItem(depth: number): Record<string, unknown> {
  return {
    type: "object",
    properties:
      depth > 1
        ? { ...publicUgcItemProps, replies: { type: "array", items: nestedPublicItem(depth - 1) } }
        : { ...publicUgcItemProps },
  };
}

export const publicUgcItemSchema = nestedPublicItem(UGC_MAX_NESTING_DEPTH);

/**
 * A review at the top of its thread: a post, and the purchase badge. The
 * answers under it are posts as everywhere else, with no badge.
 */
const reviewRoot = nestedPublicItem(UGC_MAX_NESTING_DEPTH) as {
  type: string;
  properties: Record<string, unknown>;
};
export const publicReviewItemSchema = {
  ...reviewRoot,
  required: ["verifiedPurchase"],
  properties: {
    ...reviewRoot.properties,
    verifiedPurchase: {
      type: "boolean",
      description:
        "The author has a paid order holding this item, in any of its languages. Always false " +
        "unless the shop turns on `reviews_verified_purchase`, and for a guest's review. Says " +
        "only that: never which order, when or for how much.",
    },
  },
};

export const publicCommentListSchema = {
  type: "object",
  required: ["items", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: publicUgcItemSchema },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

export const publicReviewListSchema = {
  type: "object",
  required: ["items", "summary", "total", "page", "pageSize"],
  properties: {
    items: { type: "array", items: publicReviewItemSchema },
    summary: {
      type: "object",
      required: ["average", "count", "breakdown"],
      properties: {
        average: { type: ["number", "null"] },
        count: { type: "integer" },
        // Keyed by the rating value (1..scale, and `scale` is per content
        // type), so the KEYS are data — but the counts behind them are not,
        // and a typed `additionalProperties` filters those without pinning a
        // key set that varies by type.
        breakdown: { type: "object", additionalProperties: { type: "integer" } },
      },
    },
    total: { type: "integer" },
    page: { type: "integer" },
    pageSize: { type: "integer" },
  },
} as const;

/** What `uploadUgcAttachment` hands back — an id to attach, never a URL. */
export const ugcAttachmentSchema = {
  type: "object",
  required: ["assetId", "mimeType", "originalName"],
  properties: {
    assetId: { type: "string" },
    mimeType: { type: "string" },
    originalName: { type: "string" },
  },
} as const;

/** The proof-of-work refusal (428) — the challenge to solve and retry with. */
export const powChallengeSchema = {
  type: "object",
  required: ["error", "challengeRequired", "powChallenge"],
  properties: {
    error: { type: "string" },
    challengeRequired: { type: "boolean" },
    powChallenge: {
      type: "object",
      required: ["prefix", "difficulty"],
      properties: { prefix: { type: "string" }, difficulty: { type: "integer" } },
    },
  },
} as const;

/** `reportPost` answers with the fact and nothing about the report row. */
export const ugcReportResultSchema = {
  type: "object",
  required: ["reported"],
  properties: { reported: { type: "boolean" } },
} as const;

// ---------------------------------------------------------------------
// Public PROFILES (#922 W7.10)
//
// `getPublicProfile`'s header promises "no email or internal id ever appears",
// and the own-profile DTO deliberately keeps `avatarAssetId` (the caller needs
// the id to re-submit the form) while the public view keeps only `avatarUrl`.
// That distinction lived in two mappers and in nothing the wire enforced.
// ---------------------------------------------------------------------

/** The caller's own profile — `toOwnProfileDTO` in `ugc-profile.service.ts`. */
export const ownProfileSchema = {
  type: "object",
  properties: {
    handle: { type: "string" },
    displayName: { type: ["string", "null"] },
    bio: { type: ["string", "null"] },
    avatarAssetId: { type: ["string", "null"] },
    avatarUrl: { type: ["string", "null"] },
    isPublic: { type: "boolean" },
    profileStatus: { type: "string" },
  },
} as const;

/** `null` is the answer for a user who has never opted in — not a 404. */
export const myProfileResponseSchema = {
  type: "object",
  required: ["profile"],
  properties: {
    profile: { type: ["object", "null"], properties: ownProfileSchema.properties },
  },
} as const;

/** The public profile page — `PublicProfileView`. No id, no email, no status. */
export const publicProfileSchema = {
  type: "object",
  required: ["handle", "displayName", "bio", "avatarUrl", "posts", "total", "page", "pageSize"],
  properties: {
    // The page metadata describes `posts` — the profile itself is one row, and
    // the response is "a profile plus a PAGE of their approved UGC".
    ...paginationMetaProperties,
    handle: { type: "string" },
    displayName: { type: ["string", "null"] },
    bio: { type: ["string", "null"] },
    avatarUrl: { type: ["string", "null"] },
    posts: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          kind: { type: "string" },
          rating: { type: ["integer", "null"] },
          title: { type: ["string", "null"] },
          bodyHtml: { type: "string" },
          entryTitle: { type: ["string", "null"] },
          createdAt: { type: "string" },
        },
      },
    },
  },
} as const;

/**
 * What `GET /content/{typeKey}/{slug}/ugc-form` tells a visitor to collect —
 * `UgcCollectionPlan` (#1096).
 *
 * It was an open object, on a public read that carries the VIEWER's own name,
 * email and mobile as pre-fill. Declared, every key of it is one somebody chose
 * to publish; open, it was whatever `resolveCollectionPlan` returned next.
 */
export const ugcCollectionPlanSchema = {
  type: "object",
  required: ["fields", "rating", "maxDepth", "allowPrivate", "canPost", "canReply"],
  additionalProperties: false,
  properties: {
    fields: {
      type: "array",
      items: {
        type: "object",
        required: ["key", "requirement", "prefilled"],
        additionalProperties: false,
        properties: {
          key: { type: "string", enum: UGC_FIELD_KEYS },
          requirement: { type: "string", enum: ["optional", "required"] },
          prefilled: { type: "boolean" },
          value: {
            type: "string",
            description: "The signed-in viewer's own value, when `prefilled`; absent otherwise.",
          },
        },
      },
    },
    rating: {
      type: "object",
      required: ["enabled", "scale", "required"],
      additionalProperties: false,
      properties: {
        enabled: { type: "boolean" },
        scale: { type: "integer" },
        required: { type: "boolean" },
      },
    },
    maxDepth: { type: "integer" },
    allowPrivate: { type: "boolean" },
    canPost: { type: "boolean" },
    canReply: { type: "boolean" },
    denyReason: {
      type: "string",
      enum: ["submit_closed", "login_required", "guests_not_allowed"],
    },
  },
} as const;
