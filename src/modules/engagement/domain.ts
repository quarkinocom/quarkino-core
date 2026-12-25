import { ENGAGEMENT_PERSON_RELATIONS } from "../../services/form/person-relations.js";
import { ENGAGEMENT_MERGE_STEPS } from "./account-merge.js";
import { FORM_SUBMITTED, REVIEW_MODERATED } from "./public/events.js";
import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import { caseEvents } from "../../services/notifications/events/case.events.js";
import { formEvents } from "../../services/notifications/events/form.events.js";
import { newsletterEvents } from "../../services/notifications/events/newsletter.events.js";
import { ugcEvents } from "../../services/notifications/events/ugc.events.js";
import { newsletterConsentRecord } from "./newsletter/services/consent-record.js";
import { engagementFormStore } from "../../services/form/form-store.js";
import { ENGAGEMENT_TRANSLATABLES } from "../../services/form/form.translatables.js";
import { FORM_RECIPE_KINDS, FORM_RECIPE_RECORDS } from "../../services/form/recipe-kinds.js";
import { UGC_RECIPE_KINDS, UGC_RECIPE_RECORDS } from "../../services/ugc/recipe-kinds.js";
import { pagesFollowTheAuthor } from "../../services/ugc/author-pages.decorator.js";

/** Engagement's domain registries (M72 T72.3): forms, the newsletter, cases and posts. */
export const ENGAGEMENT_DOMAIN = {
  notificationEvents: [...newsletterEvents, ...formEvents, ...caseEvents, ...ugcEvents],
  domainEvents: [FORM_SUBMITTED, REVIEW_MODERATED],
  // M72 T72.5: the capabilities its inboxes, the newsletter, cases and posts.
  // M76 T76.2 (#1288): and `forms:manage`, once the form field metadata was
  // its route.
  capabilities: capabilitiesNamed([
    "forms:manage",
    "submissions:manage",
    "newsletter:manage",
    "newsletter:view",
    "cases:manage",
    "cases:author",
    "ugc:manage",
  ]),
  // M76 T76.2: the newsletter's subscribers are the record of consent the
  // kernel asks before a message that is not a receipt.
  // And its forms are the ones a shipping method or a content type names.
  strategies: [newsletterConsentRecord, engagementFormStore],
  // M76 T76.2 (#1318): a form's copy and its fields', translatable in the
  // mapping store.
  translatables: ENGAGEMENT_TRANSLATABLES,
  // M81 T81.12: what a merge of two accounts does to the rows of this module
  // that exist once per person.
  accountMergeSteps: ENGAGEMENT_MERGE_STEPS,
  // Who has written to an organisation.
  personRelations: ENGAGEMENT_PERSON_RELATIONS,
  // #251: the pages that showed an account's posts, refreshed when the
  // account is deactivated, reactivated or erased.
  decorators: [pagesFollowTheAuthor],
  // M76 D76.9: a recipe's form fields, forms and posts, and how a recipe's
  // rows of each are taken back.
  recipeStepKinds: [...FORM_RECIPE_KINDS, ...UGC_RECIPE_KINDS],
  recipeRecords: [...FORM_RECIPE_RECORDS, ...UGC_RECIPE_RECORDS],
} satisfies Contributions;
