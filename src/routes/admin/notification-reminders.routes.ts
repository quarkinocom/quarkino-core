import type { FastifyInstance } from "fastify";
import { instanceWrite } from "../../plugins/instance-guard.js";
import {
  getReminder,
  getReminderOccurrences,
  getReminders,
  patchReminder,
} from "../../controllers/notifications/admin-notification-reminder.controller.js";
import {
  errorRef,
  reminderKeyParamsSchema,
  reminderListResponseSchema,
  reminderOccurrenceListQuerySchema,
  reminderOccurrenceListResponseSchema,
  reminderResponseSchema,
  updateReminderBodySchema,
} from "../../models/notifications/reminder.schemas.js";
import type { UpdateReminderInput } from "../../services/notifications/reminders/reminder-admin.service.js";
import type { ListQueryInput } from "../../utils/list-query.js";

/**
 * The scheduled reminders (#1333): which of them are on, when each fires, and
 * what became of every occurrence. Under the notification desk's permissions,
 * like the events they send; the occurrences are the platform's to read.
 */
export default function adminNotificationReminderRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  const list = fastify.requirePermission(
    "notifications.list",
    "GET /admin/notifications/reminders",
  );
  const view = fastify.requirePermission(
    "notifications.view",
    "GET /admin/notifications/reminders/:key",
  );
  const edit = instanceWrite(
    fastify,
    "notifications.edit",
    "PATCH /admin/notifications/reminders/:key",
  );
  const occurrences = fastify.requirePermission(
    "notifications.view",
    "GET /admin/notifications/reminders/:key/occurrences",
  );

  const tag = "admin-notifications";
  const sec = [{ cookieAuth: [] }];

  fastify.get(
    "/",
    {
      onRequest: list,
      schema: {
        tags: [tag],
        summary: "The scheduled reminders, and whether each is on",
        operationId: "listNotificationReminders",
        description:
          "Every reminder an enabled module defines, by key. Each ships switched off. Never " +
          "paginated: the list is the code's, and an operator cannot add to it.",
        security: sec,
        response: { 200: reminderListResponseSchema, 401: errorRef, 403: errorRef },
      },
    },
    getReminders,
  );

  fastify.get<{ Params: { key: string } }>(
    "/:key",
    {
      onRequest: view,
      schema: {
        tags: [tag],
        summary: "One scheduled reminder",
        operationId: "getNotificationReminder",
        security: sec,
        params: reminderKeyParamsSchema,
        response: {
          200: reminderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getReminder,
  );

  fastify.patch<{ Params: { key: string }; Body: UpdateReminderInput }>(
    "/:key",
    {
      onRequest: edit,
      schema: {
        tags: [tag],
        summary: "Switch a reminder, or set when it fires",
        operationId: "updateNotificationReminder",
        description:
          "`isEnabled`, `offsetsMinutes` and `batchLimit`, any of them. Offsets are stored " +
          "ascending, each once. A reminder that is on has at least one, unless it keeps its " +
          "own timing (`usesOffsets: false`), and that one takes none. The change is read by " +
          "the next scan; occurrences already claimed keep the offset they were claimed at.",
        security: sec,
        params: reminderKeyParamsSchema,
        body: updateReminderBodySchema,
        response: {
          200: reminderResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
          422: errorRef,
        },
      },
    },
    patchReminder,
  );

  fastify.get<{ Params: { key: string }; Querystring: ListQueryInput & { status?: string } }>(
    "/:key/occurrences",
    {
      onRequest: occurrences,
      schema: {
        tags: [tag],
        summary: "What became of a reminder's occurrences (paginated)",
        operationId: "listNotificationReminderOccurrences",
        "x-instance-only": "root",
        description:
          "One row per subject and offset the reminder was due for: `PENDING`, `SENT`, " +
          "`SKIPPED` or `CANCELLED`, with the reason for the last two. Platform " +
          "administrators only: the subjects are every organisation's.",
        security: sec,
        params: reminderKeyParamsSchema,
        querystring: reminderOccurrenceListQuerySchema,
        response: {
          200: reminderOccurrenceListResponseSchema,
          400: errorRef,
          401: errorRef,
          403: errorRef,
          404: errorRef,
        },
      },
    },
    getReminderOccurrences,
  );
}
