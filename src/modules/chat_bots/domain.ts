import type { Contributions } from "../contributions.js";
import { chatBotIdentityProviders } from "../../services/chat-bots/identities.js";
import { chatBotInvoiceProvider } from "../../services/chat-bots/invoice.js";
import { chatBotApiProvider } from "../../services/chat-bots/provider.js";

/**
 * What the `chat_bots` module adds to other units' registries (M81 T81.16):
 * a channel provider to the kernel's, an identity provider per messenger to
 * the kernel's, and a payment provider to payments'. It is the first module
 * to contribute a channel provider and a payment provider from outside the
 * unit that declared the slot.
 */
export const CHAT_BOTS_DOMAIN = {
  notificationChannelProviders: [chatBotApiProvider],
  identityProviders: [...chatBotIdentityProviders],
  paymentProviders: [chatBotInvoiceProvider],
} satisfies Contributions;
