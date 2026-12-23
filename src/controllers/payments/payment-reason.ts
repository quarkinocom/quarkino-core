import type { FastifyRequest } from "fastify";
import { translatorFor } from "../../i18n/request-translator.js";

/**
 * A closed attempt's `reason`, as a reader is shown it (#174). The scheduled
 * re-check writes a catalogue key (`payment.recheck.*`), resolved here in the
 * request's language; anything else is an operator's own words, shown as they
 * were written.
 */
const SYSTEM_REASON = /^payment\.recheck\.[a-z_]+$/;

export async function reasonReader(
  request: FastifyRequest,
): Promise<(reason: string | null) => string | null> {
  const t = await translatorFor(request);
  return (reason) => (reason && SYSTEM_REASON.test(reason) ? t(reason) : reason);
}
