import meCasesRoutes from "../../routes/case/me-cases.routes.js";
import meDashboardRoutes from "../../routes/account/me-dashboard.routes.js";
import meSavedArticlesRoutes from "../../routes/account/me-saved-articles.routes.js";
import meUgcRoutes from "../../routes/ugc/me-ugc.routes.js";
import ugcActionRoutes from "../../routes/ugc/ugc-actions.routes.js";
import meProfileRoutes from "../../routes/ugc/me-profile.routes.js";
import ugcContentRoutes from "../../routes/ugc/ugc-content.routes.js";
import profilesRoutes from "../../routes/ugc/profiles.routes.js";
import newsletterUnsubscribeRoutes from "./newsletter/routes/newsletter-unsubscribe.routes.js";
import newsletterRoutes from "./newsletter/routes/newsletter.routes.js";
import formRoutes from "../../routes/form/forms.routes.js";
import casesRoutes from "../../routes/case/cases.routes.js";
import adminFormFieldRoutes from "../../routes/admin/form-fields.routes.js";
import adminFormRoutes from "../../routes/admin/forms.routes.js";
import adminSubmissionRoutes from "../../routes/admin/submissions.routes.js";
import adminNewsletterRoutes from "./newsletter/routes/admin-newsletter.routes.js";
import adminCaseRoutes from "../../routes/admin/cases.routes.js";
import adminUgcRoutes from "../../routes/admin/ugc.routes.js";
import adminFormFieldMetadataRoutes from "../../routes/admin/form-field-metadata.routes.js";
import { defineModule } from "../define.js";
import { ENGAGEMENT_UNIT } from "./unit.js";

/**
 * The `engagement` module (M70 T70.2, D70.1): what visitors send and write —
 * forms, newsletter, cases, reviews, comments and public profiles. It has no
 * worker and no schedule of its own.
 */
export const engagementModule = defineModule({
  ...ENGAGEMENT_UNIT,
  routes: [
    { scope: "me", prefix: "/me/cases", feature: "cases", plugin: meCasesRoutes },
    { scope: "me", prefix: "/me", feature: "cases", plugin: meDashboardRoutes },
    // Bookmarks: the engagement module's own, gated on no feature of it (F-447).
    { scope: "me", prefix: "/me", plugin: meSavedArticlesRoutes },
    // M24 own reviews/comments
    { scope: "me", prefix: "/me/ugc", plugin: meUgcRoutes },
    // M24 react/report on any post
    { scope: "public", prefix: "/ugc", plugin: ugcActionRoutes },
    { scope: "me", prefix: "/me/profile", feature: "public_profiles", plugin: meProfileRoutes },
    // M24 UGC authoring on entries
    { scope: "public", prefix: "/content", plugin: ugcContentRoutes },
    { scope: "public", prefix: "/profiles", feature: "public_profiles", plugin: profilesRoutes },
    { scope: "public", prefix: "/newsletter", feature: "newsletter", plugin: newsletterRoutes },
    // The way out of mails already delivered: gated on no feature (F-443).
    { scope: "public", prefix: "/newsletter", plugin: newsletterUnsubscribeRoutes },
    { scope: "public", prefix: "/forms", feature: "forms", plugin: formRoutes },
    // M22 public case tracking
    { scope: "public", prefix: "/cases", feature: "cases", plugin: casesRoutes },
    { scope: "admin", prefix: "/form-fields", feature: "forms", plugin: adminFormFieldRoutes },
    { scope: "admin", prefix: "/forms", feature: "forms", plugin: adminFormRoutes },
    { scope: "admin", prefix: "/submissions", feature: "forms", plugin: adminSubmissionRoutes },
    { scope: "admin", prefix: "/newsletter", feature: "newsletter", plugin: adminNewsletterRoutes },
    // M22 case CRM (cases:manage)
    { scope: "admin", prefix: "/cases", feature: "cases", plugin: adminCaseRoutes },
    // M24 UGC moderation (ugc:manage)
    { scope: "admin", prefix: "/ugc", plugin: adminUgcRoutes },
    // What a form's fields are (M35 T35.3a), beside the kernel's surfaces at
    // the same prefix (M76 T76.2, #1288). Not gated on `forms`, as it was not
    // when the kernel served it: the move changes whose route it is, not when
    // it answers.
    { scope: "admin", prefix: "/field-metadata", plugin: adminFormFieldMetadataRoutes },
  ],
  workers: [],
  schedules: [],
});
