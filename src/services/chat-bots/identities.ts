import { defineIdentityProvider } from "../../modules/kernel/public/identities.js";
import { CHAT_BOT_DIALECTS } from "./dialects.js";
import { CHAT_BOTS_FEATURE } from "./features.js";

/**
 * A messenger as an identity provider (M81 T81.16, on M81 T81.11): one per
 * dialect, and its subject is the messenger's own id for a person, which in a
 * private chat is the chat's id. That is what lets one number be both who a
 * handler signs in and where a notification is sent.
 *
 * Each CAN be a person's first way in. Whether it may be, on an instance, is
 * the operator's list (`auth_identity_providers_creating_accounts`), which is
 * empty until they add it.
 */
export const chatBotIdentityProviders = CHAT_BOT_DIALECTS.map((dialect) =>
  defineIdentityProvider({
    key: dialect.identityProvider,
    label: dialect.label,
    labelKey: `chat_bots.identity.${dialect.identityProvider}`,
    createsAccounts: true,
    feature: CHAT_BOTS_FEATURE,
  }),
);
