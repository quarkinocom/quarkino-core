/**
 * Channel providers, as a module sees them (M81 T81.15, D81.13).
 *
 * A module that can reach a person some way the kernel cannot (a gateway, a
 * messenger's bot) declares a provider (`defineChannelProvider`) and
 * contributes it through `notificationChannelProviders`. An operator then
 * configures a channel of its type, several if they wish, and routes events to
 * it like to any other. The kinds are the kernel's: a provider is of one of
 * them, and its messages arrive in that kind's contract.
 *
 * The contract, the failure classes and the markup of a chat message's text
 * are re-exported here so a module imports them from one door.
 * `docs/notification-channel-providers.md` is the guide.
 */
export { defineChannelProvider } from "../../../services/notifications/providers/define.js";
export {
  ChannelSendError,
  statedUnitPrice,
  type BatchSendOutcome,
  type ChannelConfigField,
  type ChannelFailureClass,
  type ChannelLimits,
  type ChannelSendCost,
  type ChannelUnitPrice,
  type NotificationChannelProvider,
  type ReceiptSupport,
} from "../../../services/notifications/providers/types.js";
export {
  CHAT_BUTTON_DATA_MAX_BYTES,
  CHAT_MAX_BUTTONS,
  type ChannelMessage,
  type ChatButton,
  type ChatChannelMessage,
  type EmailChannelMessage,
  type InboxChannelMessage,
  type PatternChannelMessage,
  type PushChannelMessage,
  type RenderContract,
  type TextChannelMessage,
} from "../../../services/notifications/render/contracts.js";
export {
  chatMarkdownSpans,
  chatMarkdownToPlain,
  escapeChatMarkdown,
  type ChatSpan,
} from "../../../services/notifications/render/chat-markdown.js";
export type { ChannelKind } from "../../../services/notifications/channels/kinds.js";
