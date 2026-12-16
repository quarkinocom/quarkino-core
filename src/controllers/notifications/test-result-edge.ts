import type { FastifyRequest } from "fastify";
import { translatorFor } from "../../i18n/request-translator.js";
import type { TestResult } from "../../services/notifications/channel-admin.service.js";

/**
 * Resolve a `TestResult`'s `error` KEY into the caller's language (#917).
 *
 * The services answer a message key — never a sentence, and above all never the
 * provider's own words. The repo's rule is that labels resolve at the EDGE and
 * everything below deals in keys (`src/i18n/request-translator.ts`); this is
 * that edge, for the three routes that report a test.
 *
 * It lives in its own file rather than in one of the two controllers because
 * both of them need it, and #917 exists precisely because the previous version
 * of this logic was copied into two services and repaired in one of them.
 *
 * `reason` and `correlationId` pass through untouched: they are identifiers,
 * not prose. Support quotes the id to find the log line that does carry the
 * provider's message.
 */
export async function localisedTestResult(
  request: FastifyRequest,
  result: TestResult,
): Promise<TestResult> {
  if (!result.error) return result;
  const t = await translatorFor(request);
  return { ...result, error: t(result.error) };
}
