/**
 * Fastify's env plugin (src/plugins/env.plugin.ts) only validates config
 * when the API process boots. The queue worker is a *separate* process
 * (see src/worker.ts) that never touches Fastify, so it needs its own
 * minimal, fail-fast env loader — same philosophy, smaller surface.
 */
import "dotenv/config";

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}
