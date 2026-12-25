import fastifyEnv from "@fastify/env";
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import { assertBrowserOriginsNamed } from "../config/browser-origins.js";
import { envSchema, type EnvConfig } from "../config/env.schema.js";
import { assertMediaStorageConfigured } from "../lib/storage/s3-storage.js";
import { assertSmsTestNumbersAllowed } from "../config/sms-test-numbers.js";

declare module "fastify" {
  interface FastifyInstance {
    config: EnvConfig;
  }
}

export default fp(async function envPlugin(fastify: FastifyInstance) {
  await fastify.register(fastifyEnv, {
    schema: envSchema,
    dotenv: true,
    confKey: "config",
  });

  // Test phone numbers sign in without a text: never in production, and a
  // malformed list is found here rather than at the first sign-in.
  assertSmsTestNumbersAllowed({ ...process.env, NODE_ENV: fastify.config.NODE_ENV });

  // In production the app must have real object storage — fail fast at boot
  // rather than accept uploads it can't persist. Dev/test may run without S3.
  if (fastify.config.NODE_ENV === "production") {
    assertMediaStorageConfigured(process.env);
    // And it names who may call it from a browser, for the same reason: a
    // wildcard is found out at boot, not after a session was read cross-site.
    assertBrowserOriginsNamed({ CORS_ORIGIN: fastify.config.CORS_ORIGIN });
  }
});
