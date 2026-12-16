import type { FastifyReply } from "fastify";

/**
 * Add a token to a `Vary` header without dropping what is already there.
 *
 * 🔴 Appending rather than setting, and that is the whole reason this is a
 * shared function rather than a line at each call site. `Vary` accumulates from
 * three unrelated places on one response — CORS contributes `Origin`, the locale
 * plugin contributes `Accept-Language`, and the public content router
 * contributes the credential (#928) — and each of them runs in `onSend` knowing
 * nothing about the others. A `reply.header("Vary", …)` anywhere in that chain
 * silently discards the rest, which is a worse bug than the one being fixed:
 * losing `Accept-Language` makes a shared cache serve one language to another
 * reader.
 *
 * `Vary: *` is left alone — it already covers everything, and appending to it
 * would narrow it.
 */
export function appendVary(reply: FastifyReply, ...tokens: string[]): void {
  const existing = reply.getHeader("vary");
  const parts = (
    Array.isArray(existing) ? existing.join(",") : typeof existing === "string" ? existing : ""
  )
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.some((part) => part.toLowerCase() === "*")) return;
  for (const token of tokens) {
    if (!parts.some((part) => part.toLowerCase() === token.toLowerCase())) parts.push(token);
  }
  reply.header("vary", parts.join(", "));
}
