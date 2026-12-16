/**
 * A tiny, malformed-tolerant `Accept-Language` parser (M27 T27.2, RFC 7231
 * §5.3.5). Returns the requested language tags in descending preference order —
 * lower-cased, de-duplicated, `q=0` dropped, the `*` wildcard skipped. For a
 * regional tag (`fa-IR`) the base (`fa`) is emitted right after it, so a
 * negotiation that only enables the base language still matches. Never throws:
 * garbage input yields an empty list (the caller then falls back to the default
 * locale).
 */
export function parseAcceptLanguage(header: string | string[] | undefined): string[] {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw || typeof raw !== "string") return [];

  const scored: { code: string; q: number; order: number }[] = [];
  let order = 0;
  for (const part of raw.split(",")) {
    const [tagRaw, ...params] = part.trim().split(";");
    const tag = tagRaw?.trim().toLowerCase();
    if (!tag) continue;

    let q = 1;
    for (const param of params) {
      const match = param.trim().match(/^q=(.*)$/i);
      if (match) {
        const parsed = Number(match[1]);
        q = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 1) : 0;
      }
    }
    scored.push({ code: tag, q, order: order++ });
  }

  // Highest q first; ties keep the header's original order (stable).
  scored.sort((a, b) => b.q - a.q || a.order - b.order);

  const out: string[] = [];
  for (const { code, q } of scored) {
    if (q <= 0 || code === "*") continue;
    out.push(code);
    const base = code.split("-")[0];
    if (base && base !== code) out.push(base);
  }
  return [...new Set(out)];
}
