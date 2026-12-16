import { prisma } from "../../database/prisma.js";
import {
  defineRecordSpec,
  defineStepKind,
  fieldsOf,
  type RecordSpec,
  type StepKind,
} from "../../recipes/define.js";
import { without } from "../../recipes/records.js";
import { userIdOf } from "../../recipes/refs.js";
import { systemAccessFor } from "../authz/admin-access.js";
import { whereForOrg } from "../authz/scope.js";
import { SYSTEM_ACTOR_ID } from "../history/constants.js";
import { getDefaultLocale } from "../i18n/locale-settings.js";
import { ROOT_ORGANIZATION_ID } from "../organization/constants.js";
import { moderateUgc } from "./ugc-admin.service.js";
import { actorFromUser, createPost, deleteOwnPost } from "./ugc-post.service.js";

/**
 * Engagement's post kind (M71 T71.8; M76 D76.9): a review or a comment on an
 * entry, written by a demonstration account, contributed by the engagement
 * module with how a recipe's post is read back and taken back.
 */

export interface UgcPostData {
  /** `<type>/<slug>`. */
  entry: string;
  locale?: string;
  kind: "REVIEW" | "COMMENT";
  /** The e-mail of the account that writes it. */
  author: string;
  rating?: number;
  body: string;
  status?: "APPROVED" | "PENDING";
  replies?: Array<{ author: string; body: string }>;
}

/** The system as a moderator: a plain id on the post, and the root's reach. */
const MODERATOR = () => ({ id: SYSTEM_ACTOR_ID, reach: systemAccessFor(ROOT_ORGANIZATION_ID) });

async function writePost(
  data: { entry: string; locale?: string; kind: "REVIEW" | "COMMENT" },
  author: string,
  input: { bodySource: string; rating?: number; parentId?: string },
) {
  const [type, slug] = data.entry.split("/") as [string, string];
  const locale = data.locale ?? (await getDefaultLocale());
  // Through the public path, as the author: the entry's own UGC rules (the
  // rating scale, one review per person, replies allowed) decide.
  const actor = await actorFromUser(await userIdOf(author), {});
  return createPost({ type, slug, kind: data.kind, locale }, actor, input);
}

export const ugcPostKind = defineStepKind<UgcPostData>({
  kind: "ugcPost",
  schema: {
    description:
      "A review or a comment on an entry, written by a demonstration account and moderated as the step says. Only in a demo recipe.",
    type: "object",
    required: ["entry", "kind", "author", "body"],
    additionalProperties: false,
    properties: {
      entry: {
        $ref: "#/$defs/content.entryRef",
      },
      locale: {
        $ref: "#/$defs/locale",
      },
      kind: {
        enum: ["REVIEW", "COMMENT"],
      },
      author: {
        description: "The account that writes it, by e-mail: one a user step made.",
        type: "string",
        format: "email",
        maxLength: 254,
      },
      rating: {
        type: "integer",
        minimum: 1,
        maximum: 10,
      },
      body: {
        type: "string",
        minLength: 1,
        maxLength: 5000,
      },
      status: {
        description: "Where moderation leaves it. The default is PENDING.",
        enum: ["APPROVED", "PENDING"],
      },
      replies: {
        description: "Comments under it, each by an account, approved.",
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          required: ["author", "body"],
          additionalProperties: false,
          properties: {
            author: {
              type: "string",
              format: "email",
              maxLength: 254,
            },
            body: {
              type: "string",
              minLength: 1,
              maxLength: 5000,
            },
          },
        },
      },
    },
  },
  fields: fieldsOf<UgcPostData>()([
    "entry",
    "locale",
    "kind",
    "author",
    "rating",
    "body",
    "status",
    "replies",
  ]),
  creates: ["UgcPost"],
  changes: [],
  demoOnly: "writes a review or a comment as somebody",
  // A post has no natural key: the ledger's step key is what finds it again.
  find: () => Promise.resolve(null),
  async apply(data, context) {
    const post = await writePost(data, data.author, {
      bodySource: data.body,
      ...(data.rating !== undefined ? { rating: data.rating } : {}),
    });
    context.created("UgcPost", post.id);
    if (data.status === "APPROVED") {
      await moderateUgc(MODERATOR(), post.id, { status: "APPROVED" }, { notifyAuthor: false });
    }
    for (const reply of data.replies ?? []) {
      const written = await writePost({ ...data, kind: "COMMENT" }, reply.author, {
        bodySource: reply.body,
        parentId: post.id,
      });
      context.created("UgcPost", written.id);
      await moderateUgc(MODERATOR(), written.id, { status: "APPROVED" }, { notifyAuthor: false });
    }
  },
});

export const UGC_RECIPE_KINDS: readonly StepKind[] = [ugcPostKind];

/** How removal reads back and takes back a recipe's post. */
export const UGC_RECIPE_RECORDS: readonly RecordSpec[] = [
  defineRecordSpec({
    model: "UgcPost",
    snapshot: async (id) => {
      const row = await prisma.ugcPost.findFirst({
        where: { id, ...whereForOrg("own_org", ROOT_ORGANIZATION_ID) },
      });
      if (!row || row.deletedAt) return null;
      // Votes and reports are other people's acts on it, not edits of it.
      return without(row, ["likeCount", "dislikeCount", "reportCount"]);
    },
    // Withdrawn as its author would withdraw it; purging the entry takes it.
    remove: async (id, row) => {
      if (typeof row.userId !== "string") return;
      await deleteOwnPost(row.userId, id);
    },
  }),
];
