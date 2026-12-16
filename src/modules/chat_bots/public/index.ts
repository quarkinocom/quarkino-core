/**
 * What another module may use of `chat_bots` (M81 T81.16).
 *
 * A module that depends on `chat_bots` writes a handler
 * (`defineChatUpdateHandler`, contributed through `chatUpdateHandlers`) and
 * speaks through the client it is handed, or through `chatBotApi(channelId)`
 * outside a handler. It imports from here and from nowhere else under the
 * module (`deps:check` holds it). `docs/chat-bots.md` is the guide.
 */
export { chatBotApi } from "../../../services/chat-bots/api.js";
export { ChatBotApiError, ChatBotConfigError } from "../../../services/chat-bots/client.js";
export {
  defineChatUpdateHandler,
  type ChatBotClient,
  type ChatUpdate,
  type ChatUpdateHandler,
  type InvoiceRequest,
} from "../../../services/chat-bots/define.js";
export { CHAT_BOTS_FEATURE } from "../../../services/chat-bots/features.js";
export {
  CHAT_BOT_INVOICE_PROVIDER,
  ChatBotInvoiceError,
} from "../../../services/chat-bots/invoice.js";
export { CHAT_BOT_API_TYPE } from "../../../services/chat-bots/provider.js";
// 🔒 The only source of a phone number for `identityApi.attachVerifiedPhone`
// from a chat (M81 review A4): the sender's own shared contact, or null.
export { ownContactPhone } from "../../../services/chat-bots/read-update.js";
