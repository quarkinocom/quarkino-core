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
  // #182 C6: the requester's tickets and guest links.
  "helpdesk.guest_link_invalid":
    "این پیوند دیگر درخواستی را باز نمی‌کند. از تیم پشتیبانی پیوند تازه بخواهید.",
  "helpdesk.guest_tickets_off": "اینجا درخواست بدون حساب کاربری پذیرفته نمی‌شود. لطفاً وارد شوید.",
  "helpdesk.attachment_not_usable":
    "فایلی را نمی‌توان با این پیام فرستاد: آن را دوباره برای همین درخواست بارگذاری کنید.",
};
