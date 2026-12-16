import type { FastifyInstance } from "fastify";
import { defineModule } from "../../../../src/modules/define.js";
import { defineFeature } from "../../../../src/services/features/define.js";
import { errorRef } from "../../../../src/models/common.schemas.js";

/**
 * A module written from `docs/modules.md` alone (M70 T70.9 AC1): the six
 * steps, followed once, with the sample fixture as the template and no other
 * page read. It has a public route behind its own feature, an account route
 * and an admin route; it has no jobs, so steps 4 and 5 add nothing.
 * `test/contract/modules-page.test.ts` boots it.
 */

const NOTES = [{ id: "welcome", text: "Composed from the page." }];

const noteList = {
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "text"],
        properties: { id: { type: "string" }, text: { type: "string" } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

// Step 3: ordinary Fastify plugins, one per scope.
async function notesPublicRoutes(fastify: FastifyInstance) {
  fastify.get(
    "/",
    {
      schema: {
        tags: ["notes"],
        summary: "List the published notes",
        operationId: "listNotes",
        response: { 200: noteList, 404: errorRef },
      },
    },
    async () => ({ data: NOTES }),
  );
}

async function notesMeRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticate);
  fastify.get(
    "/",
    {
      schema: {
        tags: ["notes"],
        summary: "List the notes the signed-in account pinned",
        operationId: "listMyNotes",
        security: [{ cookieAuth: [] }],
        response: { 200: noteList, 401: errorRef },
      },
    },
    async () => ({ data: [] }),
  );
}

async function notesAdminRoutes(fastify: FastifyInstance) {
  fastify.addHook("onRequest", fastify.authenticateAdmin);
  fastify.get(
    "/",
    {
      onRequest: fastify.requirePermission("features.list"),
      schema: {
        tags: ["notes"],
        summary: "List every note, for an operator",
        operationId: "adminListNotes",
        security: [{ cookieAuth: [] }],
        response: { 200: noteList, 401: errorRef, 403: errorRef },
      },
    },
    async () => ({ data: NOTES }),
  );
}

// Steps 1 to 3: the manifest, its feature, its groups.
export const notesModule = defineModule({
  id: "notes",
  label: "Notes",
  description: "Short notes an operator publishes.",
  dependsOn: ["content"],
  features: [
    defineFeature({
      key: "notes",
      label: "Notes",
      description: "The public list of notes.",
      group: "content",
      defaultEnabled: true,
    }),
  ],
  routes: [
    { scope: "public", prefix: "/notes", feature: "notes", plugin: notesPublicRoutes },
    { scope: "me", prefix: "/me/notes", plugin: notesMeRoutes },
    { scope: "admin", prefix: "/notes", plugin: notesAdminRoutes },
  ],
});
