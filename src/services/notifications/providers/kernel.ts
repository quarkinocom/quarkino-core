import { inboxProvider } from "./inbox.provider.js";
import { pushFcmProvider } from "./push-fcm.provider.js";
import { pushProvider } from "./push.provider.js";
import { smsIppanelProvider } from "./sms-ippanel.provider.js";
import { smsTwilioProvider } from "./sms-twilio.provider.js";
import { smtpProvider } from "./smtp.provider.js";
import type { NotificationChannelProvider } from "./types.js";

/**
 * The providers the kernel ships (M81 T81.15), in the order the registry
 * always listed them. The kernel contributes this list through
 * `notificationChannelProviders` (`src/modules/kernel/providers.ts`), and the
 * registry answers with it where nothing was composed.
 *
 * Its own file, apart from the registry: the kernel's manifest reads the list
 * and never the lookups, so a test that replaces the registry does not take
 * the kernel's contribution with it.
 */
export const KERNEL_CHANNEL_PROVIDERS: readonly NotificationChannelProvider[] = [
  smtpProvider,
  inboxProvider,
  smsTwilioProvider,
  smsIppanelProvider,
  pushProvider,
  pushFcmProvider,
];
