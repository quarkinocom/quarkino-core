import { defineCatalogue, type MessageCatalogue } from "../catalogue.js";
import { mergeCatalog } from "../merge-catalog.js";
import { enCommon } from "./en/common.js";
import { enAuthz } from "./en/authz.js";
import { enValidation } from "./en/validation.js";
import { enAuth } from "./en/auth.js";
import { enSecurity } from "./en/security.js";
import { enAccount } from "./en/account.js";
import { enField } from "./en/field.js";
import { enFieldGroup } from "./en/field-group.js";
import { enProfileField } from "./en/profile-field.js";
import { enUser } from "./en/user.js";
import { enSearch } from "./en/search.js";
import { enMedia } from "./en/media.js";
import { enAdmin } from "./en/admin.js";
import { enSettings } from "./en/settings.js";
import { enNotification } from "./en/notification.js";
import { enNotificationVariable } from "./en/notification-variable.js";
import { enFeature } from "./en/feature.js";
import { enDashboard } from "./en/dashboard.js";
import { enDashboardWidget } from "./en/dashboard-widget.js";
import { enKernelReportLabels } from "./en/report-labels.js";
import { enKernelSettingLabels } from "./en/setting-labels.js";
import { enKernelFeatureLabels } from "./en/feature-labels.js";
import { enKernelCapabilityLabels } from "./en/capability-labels.js";
import { enKernelClientScopeLabels } from "./en/client-scope-labels.js";
import { enKernelEventLabels } from "./en/event-labels.js";
import { enKernelAuditLabels } from "./en/audit-labels.js";
import { enKernelTransferLabels } from "./en/transfer-labels.js";
import { enLocale } from "./en/locale.js";
import { enMessageOverride } from "./en/message-override.js";
import { enTranslation } from "./en/translation.js";
import { enMoney } from "./en/money.js";
import { enOrganization } from "./en/organization.js";
import { enDepartment } from "./en/department.js";
import { enUploadPolicy } from "./en/upload-policy.js";
import { enDivisionPacks } from "./en/division-packs.js";
import { enDivisionImports } from "./en/division-imports.js";
import { enDivisionPackOperator } from "./en/division-pack-operator.js";
import { enMediaUploads } from "./en/media-uploads.js";
import { enHistory } from "./en/history.js";
import { enRetention } from "./en/retention.js";
import { enReport } from "./en/report.js";
import { enAutomation } from "./en/automation.js";
import { enGlossary } from "./en/glossary.js";
import { enTransfer } from "./en/transfer.js";
import { enNotificationPreferences } from "./en/notification-preferences.js";
import { enContact } from "./en/contact.js";
import { enGeo } from "./en/geo.js";
import { enIpBlock } from "./en/ip-block.js";
import { enOutbound } from "./en/outbound.js";
import { enNav } from "./en/nav.js";
import { faCommon } from "./fa/common.js";
import { faAuthz } from "./fa/authz.js";
import { faValidation } from "./fa/validation.js";
import { faAuth } from "./fa/auth.js";
import { faSecurity } from "./fa/security.js";
import { faAccount } from "./fa/account.js";
import { faField } from "./fa/field.js";
import { faFieldGroup } from "./fa/field-group.js";
import { faProfileField } from "./fa/profile-field.js";
import { faUser } from "./fa/user.js";
import { faSearch } from "./fa/search.js";
import { faMedia } from "./fa/media.js";
import { faAdmin } from "./fa/admin.js";
import { faSettings } from "./fa/settings.js";
import { faNotification } from "./fa/notification.js";
import { faNotificationVariable } from "./fa/notification-variable.js";
import { faFeature } from "./fa/feature.js";
import { faDashboard } from "./fa/dashboard.js";
import { faDashboardWidget } from "./fa/dashboard-widget.js";
import { faKernelReportLabels } from "./fa/report-labels.js";
import { faKernelSettingLabels } from "./fa/setting-labels.js";
import { faKernelFeatureLabels } from "./fa/feature-labels.js";
import { faKernelCapabilityLabels } from "./fa/capability-labels.js";
import { faKernelClientScopeLabels } from "./fa/client-scope-labels.js";
import { faKernelEventLabels } from "./fa/event-labels.js";
import { faKernelAuditLabels } from "./fa/audit-labels.js";
import { faKernelTransferLabels } from "./fa/transfer-labels.js";
import { faLocale } from "./fa/locale.js";
import { faMessageOverride } from "./fa/message-override.js";
import { faTranslation } from "./fa/translation.js";
import { faMoney } from "./fa/money.js";
import { faOrganization } from "./fa/organization.js";
import { faDepartment } from "./fa/department.js";
import { faUploadPolicy } from "./fa/upload-policy.js";
import { faDivisionPacks } from "./fa/division-packs.js";
import { faDivisionImports } from "./fa/division-imports.js";
import { faDivisionPackOperator } from "./fa/division-pack-operator.js";
import { faMediaUploads } from "./fa/media-uploads.js";
import { faHistory } from "./fa/history.js";
import { faRetention } from "./fa/retention.js";
import { faReport } from "./fa/report.js";
import { faAutomation } from "./fa/automation.js";
import { faGlossary } from "./fa/glossary.js";
import { faTransfer } from "./fa/transfer.js";
import { faNotificationPreferences } from "./fa/notification-preferences.js";
import { faContact } from "./fa/contact.js";
import { faGeo } from "./fa/geo.js";
import { faIpBlock } from "./fa/ip-block.js";
import { faOutbound } from "./fa/outbound.js";
import { faNav } from "./fa/nav.js";

/**
 * The kernel's message catalogues (M27; per owner since M72 T72.6): the words
 * of everything present with every module disabled. `en` is the authoring
 * baseline, and `fa` mirrors it key for key; the parity test fails naming the
 * unit, the locale and the key. Each module's catalogues live in its own tree
 * (`src/modules/<id>/messages/`), and `mergeCatalog` fails fast on a duplicate
 * key across this unit's domain files.
 */
export const KERNEL_CATALOGUES: readonly MessageCatalogue[] = Object.freeze([
  defineCatalogue({
    unit: "kernel",
    locale: "en",
    messages: mergeCatalog([
      enNav,
      enCommon,
      enAuthz,
      enValidation,
      enAuth,
      enSecurity,
      enAccount,
      enField,
      enFieldGroup,
      enProfileField,
      enUser,
      enSearch,
      enMedia,
      enAdmin,
      enSettings,
      enNotification,
      enFeature,
      enDashboard,
      enDashboardWidget,
      enKernelReportLabels,
      enKernelSettingLabels,
      enKernelFeatureLabels,
      enKernelCapabilityLabels,
      enKernelClientScopeLabels,
      enKernelEventLabels,
      enKernelAuditLabels,
      enKernelTransferLabels,
      enLocale,
      enMessageOverride,
      enTranslation,
      enMoney,
      enOrganization,
      enDepartment,
      enUploadPolicy,
      enDivisionPacks,
      enDivisionImports,
      enDivisionPackOperator,
      enMediaUploads,
      enHistory,
      enRetention,
      enReport,
      enAutomation,
      enGlossary,
      enTransfer,
      enNotificationPreferences,
      enNotificationVariable,
      enContact,
      enGeo,
      enIpBlock,
      enOutbound,
    ]),
  }),
  defineCatalogue({
    unit: "kernel",
    locale: "fa",
    messages: mergeCatalog([
      faNav,
      faCommon,
      faAuthz,
      faValidation,
      faAuth,
      faSecurity,
      faAccount,
      faField,
      faFieldGroup,
      faProfileField,
      faUser,
      faSearch,
      faMedia,
      faAdmin,
      faSettings,
      faNotification,
      faFeature,
      faDashboard,
      faDashboardWidget,
      faKernelReportLabels,
      faKernelSettingLabels,
      faKernelFeatureLabels,
      faKernelCapabilityLabels,
      faKernelClientScopeLabels,
      faKernelEventLabels,
      faKernelAuditLabels,
      faKernelTransferLabels,
      faLocale,
      faMessageOverride,
      faTranslation,
      faMoney,
      faOrganization,
      faDepartment,
      faUploadPolicy,
      faDivisionPacks,
      faDivisionImports,
      faDivisionPackOperator,
      faMediaUploads,
      faHistory,
      faRetention,
      faReport,
      faAutomation,
      faGlossary,
      faTransfer,
      faNotificationPreferences,
      faNotificationVariable,
      faContact,
      faGeo,
      faIpBlock,
      faOutbound,
    ]),
  }),
]);
