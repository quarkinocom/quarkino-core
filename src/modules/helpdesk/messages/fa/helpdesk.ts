/**
 * Persian catalogue of the `helpdesk` module (#182). A key nothing names is
 * refused (`message-key-reachability`), so each one here is thrown somewhere.
 */
export const faHelpdesk: Readonly<Record<string, string>> = {
  // #182 C3: appending a message.
  "helpdesk.conversation_not_found": "گفتگو پیدا نشد.",
  "helpdesk.closed_read_only": "این گفتگو بسته شده است و چیزی به آن افزوده نمی‌شود.",
  "helpdesk.stale_reply":
    "پس از پیامی که به آن پاسخ دادید، کس دیگری پاسخ داده است. پیام‌های تازه را بخوانید و دوباره بفرستید.",
  "helpdesk.message_id_taken": "این شناسهٔ پیام از قبل برای پیام دیگری به کار رفته است.",
  // #182 C5a: the presence limit.
  "helpdesk.rate_limited": "درخواست‌ها برای این گفتگو بیش از حد است. کمی بعد دوباره تلاش کنید.",
};
