import { KERNEL_PERSON_RELATIONS } from "../../services/organization/person-relations.js";
import {
  ASSET_CHANGED,
  ASSETS_REBUILT,
  FORM_SUBMITTED,
  MEMBERSHIP_CHANGED,
  SETTING_CHANGED,
  USER_ABSORBED,
  USER_REGISTERED,
} from "./public/events.js";
import { KERNEL_MERGE_STEPS } from "../../services/account/merge/kernel-steps.js";
import type { Contributions } from "../contributions.js";
import { capabilitiesNamed } from "../../services/authz/capability-registry.js";
import { ALL_FIELD_TYPES } from "../../services/fields/types/index.js";
import { accountEvents } from "../../services/notifications/events/account.events.js";
import { authEvents } from "../../services/notifications/events/auth.events.js";
import { broadcastEvents } from "../../services/notifications/events/broadcast.events.js";
import { erasureEvents } from "../../services/notifications/events/claim.events.js";
import { automationEvents } from "../../services/notifications/events/content.events.js";
import { instanceOpsEvents } from "../../services/notifications/events/ops.events.js";
import { organizationEvents } from "../../services/notifications/events/organization.events.js";
import { remarkEvents } from "../../services/notifications/events/remark.events.js";
import { reportEvents } from "../../services/notifications/events/report.events.js";
import { timelineEvents } from "../../services/notifications/events/timeline.events.js";
import { HTTP_NOT_FOUND } from "./public/not-found.js";
import { ACCOUNT_PROVISION, ADDRESS_PROVED, SIGN_IN_COMPLETE } from "./public/accounts.js";
import { ACCOUNT_STANDING_CHANGE } from "./public/account-standing.js";
import { ORGANIZATION_PROVISION } from "./public/organizations.js";
import { MARKETING_CONSENT } from "./public/marketing-consent.js";
import { noConsentRecord } from "../../services/notifications/consent.js";
import { FORM_STORE } from "./public/form-store.js";
import { PUBLIC_READ_SCOPE } from "../../services/clients/service-reader.js";
import { noFormStore } from "../../services/organization/instance-references.js";
import { ORDER_STORE } from "./public/order-store.js";
import { DEPARTMENT_WORK } from "./public/department-work.js";
import { noDepartmentWork } from "../../services/department/department-work.js";
import { PRIVATE_FILE_DOORS } from "./public/private-files.js";
import { noPrivateFileDoor } from "../../services/media/private-file-doors.js";
import { noOrderStore } from "../../services/organization/order-references.js";
import { SETTING_INVALIDATE } from "../../services/settings/setting-invalidation.js";
import { KERNEL_TRANSLATABLES } from "../../services/i18n/kernel.translatables.js";
import { KERNEL_RECIPE_KINDS, KERNEL_RECIPE_RECORDS } from "../../recipes/handlers/kernel.js";
import { divisionPackKind, divisionPackRecord } from "../../services/geo/packs/recipe-kind.js";
import { KERNEL_AUDIT_ACTIONS } from "../../services/audit/audit.service.js";
import { KERNEL_ASSET_INTENTS } from "../../services/media/asset-intent.js";
import { KERNEL_UPLOAD_POLICIES } from "../../services/media/define.js";
import { INBOX_STREAM } from "../../services/notifications/inbox-kind.js";

/**
 * The kernel's domain registries (M72 T72.3): what accounts, the instance, its
 * automation providers and its reports notify about, and every field type: the
 * field engine is the kernel's, and each surface's storage names its types.
 */
export const KERNEL_DOMAIN = {
  notificationEvents: [
    ...authEvents,
    ...accountEvents,
    ...instanceOpsEvents,
    ...erasureEvents,
    ...automationEvents,
    ...remarkEvents,
    ...organizationEvents,
    ...timelineEvents,
    ...reportEvents,
    // M81 T81.17: the two classes a broadcast is sent as, and its end.
    ...broadcastEvents,
  ],
  fieldTypes: [...ALL_FIELD_TYPES],
  // M81 T81.19: the audit registry's values, the six system upload policies
  // and the four upload intents, listed as a module's own are and under the
  // names they are stored with.
  auditActions: KERNEL_AUDIT_ACTIONS,
  // #286: a storefront's server's public reads, counted as the client.
  clientScopes: [PUBLIC_READ_SCOPE],
  uploadPolicies: KERNEL_UPLOAD_POLICIES,
  assetIntents: KERNEL_ASSET_INTENTS,
  // M72 T72.5: every capability a kernel route or registry checks. The content
  // family, `specs:manage`, `translation_review:manage` and `forms:manage` left
  // with the routes they guard (M76 T76.2, #1288): the field metadata of those
  // surfaces, field sets and machine translation of entries.
  capabilities: capabilitiesNamed([
    "media:manage",
    "media:read",
    "media:author",
    "users:manage",
    "users:read",
    "organizations:manage",
    "memberships:manage",
    // #181: the teams of an organisation.
    "departments:manage",
    "settings:manage",
    "notifications:manage",
    "notifications:author",
    "impersonation:manage",
    // M81 T81.12: merging two accounts into one, which no other grant reaches.
    "users:merge",
    // F-277: removing a lost second step for somebody else.
    "second_factor_reset:manage",
    // #252: putting a number in force for somebody who lost theirs.
    "phone_override:manage",
    // M81 T81.13: the callers that are not people, and their keys.
    "service_clients:manage",
    // M81 T81.4: what the live connections are doing, read.
    "realtime:view",
    // #158: where files are stored, read and configured.
    "storage:status",
    "storage:configure",
    "storage:migrate",
    // #158 E: a link to a private file.
    "media:private_link",
    // M81 T81.17: one message to an audience, drafted, sent and stopped.
    "broadcasts:manage",
    // #1246: the URLs subscribed to domain events, and their secrets.
    "webhooks:manage",
    // #20 D14: the catalogue's sentences, overridden.
    "messages:manage",
    "impersonation_readonly:manage",
    "features:manage",
    "audit:read",
    "personal_data:export",
    "supervision:read",
    "history:search",
    "instance:manage",
    "locales:manage",
  ]),
  // M76 T76.2: the answer to a request no route matched, which content wraps
  // to serve its redirects and collect its broken links; and (#1319) what a
  // changed setting makes stale, which a module whose artifact bakes a setting
  // in and is rebuilt rather than dropped wraps. And two moments on an
  // account's way in, which the modules wrap: what a new account is given
  // (commerce's wallets), and what else a sign-in that issued a session does
  // (content's visit merge). Both stay synchronous (D76.11).
  decoratables: [
    HTTP_NOT_FOUND,
    SETTING_INVALIDATE,
    ACCOUNT_PROVISION,
    SIGN_IN_COMPLETE,
    ADDRESS_PROVED,
    // #251: an account about to be deactivated, reactivated or erased, which
    // engagement wraps to refresh the pages that showed its posts.
    ACCOUNT_STANDING_CHANGE,
    // #348: what a new organisation is given, which commerce wraps for its
    // default stock location.
    ORGANIZATION_PROVISION,
  ],
  // M76 T76.3: the facts the kernel states, for a module to react to after the commit.
  // M81 T81.12: and that two accounts became one. #182 C7: and that a form
  // was submitted, which the unit keeping forms states.
  domainEvents: [
    USER_REGISTERED,
    USER_ABSORBED,
    FORM_SUBMITTED,
    MEMBERSHIP_CHANGED,
    SETTING_CHANGED,
    ASSET_CHANGED,
    ASSETS_REBUILT,
  ],
  // M81 T81.5: the one stream the core had, as a kind of the layer.
  streamKinds: [INBOX_STREAM],
  // M81 T81.12: the kernel's part of a merge of two accounts: what a person
  // is reached by, their choices and records, and the end of the absorbed
  // account's credentials.
  accountMergeSteps: KERNEL_MERGE_STEPS,
  // Who works in an organisation, and whom its operators entered.
  personRelations: KERNEL_PERSON_RELATIONS,
  // M76 T76.2: who keeps the record of consent to marketing, which engagement
  // answers; the kernel's own answer is that nobody has consented.
  // And who keeps the forms a record may name, which engagement answers; the
  // kernel's own answer is that none resolves. #182 C6: and who keeps orders,
  // which commerce answers, for a module asking for a buyer's own order.
  // And whose door opens a module's private files (the helpdesk's attachments).
  strategySlots: [MARKETING_CONSENT, FORM_STORE, ORDER_STORE, PRIVATE_FILE_DOORS, DEPARTMENT_WORK],
  strategies: [noConsentRecord, noFormStore, noOrderStore, noPrivateFileDoor, noDepartmentWork],
  // M76 T76.2 (#1318): the copy of the kernel's own tables. Each module
  // contributes its types beside these.
  translatables: KERNEL_TRANSLATABLES,
  // M76 D76.9: the recipe kinds of the kernel's own rows (settings, features,
  // demonstration accounts, division packs), and how a recipe's row of each is
  // taken back.
  recipeStepKinds: [...KERNEL_RECIPE_KINDS, divisionPackKind],
  recipeRecords: [...KERNEL_RECIPE_RECORDS, divisionPackRecord],
} satisfies Contributions;
