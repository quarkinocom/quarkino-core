import { startChatBotUpdatesWorker } from "../../lib/queue/workers/chat-bot-updates.worker.js";
import adminChatBotRoutes from "../../routes/admin/chat-bots.routes.js";
import chatBotWebhookRoutes from "../../routes/webhooks/chat-bots.routes.js";
import { CHAT_WEBHOOK_USAGE } from "../../services/chat-bots/cli-usage.js";
import { CHAT_BOT_UPDATES_QUEUE, closeChatBotQueue } from "../../services/chat-bots/queue.js";
import { defineModule } from "../define.js";
import { CHAT_BOTS_UNIT } from "./unit.js";

/**
 * The `chat_bots` module (M81 T81.16): the webhook a messenger posts to, under
 * `/webhooks/chat`, behind the module's feature, and the worker that hands a
 * chat's updates to a handler in order.
 *
 * Opt-in (`unit.ts`): an instance that does not name it has no such route, no
 * such queue, no such worker and no `CHAT_BOT_API` channel type.
 */
export const chatBotsModule = defineModule({
  ...CHAT_BOTS_UNIT,
  routes: [
    { scope: "public", prefix: "/webhooks", feature: "chat_bots", plugin: chatBotWebhookRoutes },
    { scope: "admin", prefix: "/chat-bots", feature: "chat_bots", plugin: adminChatBotRoutes },
  ],
  workers: [{ queue: CHAT_BOT_UPDATES_QUEUE, start: startChatBotUpdatesWorker }],
  schedules: [],
  commands: [
    {
      name: "chat:webhook:set",
      usage: CHAT_WEBHOOK_USAGE,
      load: async () =>
        (await import("../../services/chat-bots/cli-webhook.js")).chatWebhookCommand,
    },
  ],
  lifecycle: {
    // The API process holds the queue to add to it; the handle is closed with the app.
    onClose: () => closeChatBotQueue(),
  },
});
