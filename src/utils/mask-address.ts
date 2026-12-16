/** `maria.rossi@example.com` → `m***@example.com`. */
function maskEmail(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0 || at === address.length - 1) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

/** `+989121234567` → `+9891***67`: the start and the end, never the middle. */
function maskNumber(number: string): string {
  const digits = number.replace(/\D/g, "");
  if (digits.length < 7) return "***";
  return `${number.startsWith("+") ? "+" : ""}${digits.slice(0, 4)}***${digits.slice(-2)}`;
}

/**
 * An address as the desk may see it. An email keeps its first letter and its
 * domain, a number its country and its last two digits, an account reference
 * (`account:<id>`) is an id and stays. Anything else, a device, a chat id or a
 * messenger's `@name`, is cut to its start.
 */
export function maskRecipient(recipient: string): string {
  if (recipient.startsWith("account:")) return recipient;
  if (recipient.startsWith("@")) return `${recipient.slice(0, 2)}***`;
  if (recipient.includes("@")) return maskEmail(recipient);
  if (/^\+?[\d\s()-]{7,}$/.test(recipient)) return maskNumber(recipient);
  return `${recipient.slice(0, 2)}***`;
}

/**
 * A failure text with every address in it masked. A provider's refusal often
 * quotes the address it refused, and the text is the one place the log could
 * otherwise give back what `maskRecipient` took out.
 */
export function maskInText(text: string | null, recipient: string): string | null {
  if (text === null) return null;
  let masked = recipient ? text.split(recipient).join(maskRecipient(recipient)) : text;
  // A messenger's handle, before the addresses: an address keeps its domain,
  // and a handle has none.
  masked = masked.replace(/(?<![^\s<>()"',;:])@(\w)\w+/g, "@$1***");
  masked = masked.replace(/[^\s<>()"',;:]+@[^\s<>()"',;:]+/g, (address) => maskEmail(address));
  return masked.replace(/\+?\d[\d\s()-]{7,}\d/g, (number) => maskNumber(number));
}
