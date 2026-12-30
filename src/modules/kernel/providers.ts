import type { Contributions } from "../contributions.js";
import { echoGenerationProvider } from "../../services/automation/providers/echo-generation.provider.js";
import { echoVisionProvider } from "../../services/automation/providers/echo-vision.provider.js";
import { echoTranslationProvider } from "../../services/automation/providers/echo.provider.js";
import { httpJsonGenerationProvider } from "../../services/automation/providers/http-json-generation.provider.js";
import { httpJsonVisionProvider } from "../../services/automation/providers/http-json-vision.provider.js";
import { httpJsonTranslationProvider } from "../../services/automation/providers/http-json.provider.js";
import {
  openaiCompatibleGenerationProvider,
  openaiCompatibleTranslationProvider,
  openaiCompatibleVisionProvider,
} from "../../services/automation/providers/openai-compatible.provider.js";
import { KERNEL_CHANNEL_PROVIDERS } from "../../services/notifications/providers/kernel.js";
import { KERNEL_BROADCAST_AUDIENCES } from "../../services/notifications/broadcasts/audiences.js";
import { GOOGLE_IDENTITY_PROVIDER } from "../../services/identity/google.js";

/**
 * The kernel's providers (M72 T72.4): the automation vendors translation, the
 * assistant and image description run on. The kernel's because machine
 * translation is: its worker and its settings are the kernel's, and a module
 * using a purpose reaches it through them.
 */
export const KERNEL_PROVIDERS = {
  translationProviders: [
    openaiCompatibleTranslationProvider,
    httpJsonTranslationProvider,
    echoTranslationProvider,
  ],
  generationProviders: [
    openaiCompatibleGenerationProvider,
    httpJsonGenerationProvider,
    echoGenerationProvider,
  ],
  visionProviders: [openaiCompatibleVisionProvider, httpJsonVisionProvider, echoVisionProvider],
  // M81 T81.15: the six ways of reaching a person the kernel ships, listed
  // like a module's rather than registered by name. Notifications are core.
  notificationChannelProviders: KERNEL_CHANNEL_PROVIDERS,
  // M81 T81.17: who a broadcast can be sent to without a module: every
  // account, and the accounts known at one identity provider.
  broadcastAudiences: KERNEL_BROADCAST_AUDIENCES,
  // M81 T81.22: Google, declared as a module declares a messenger, so the
  // Google door finds and links an account through the one identity table.
  identityProviders: [GOOGLE_IDENTITY_PROVIDER],
} satisfies Contributions;
