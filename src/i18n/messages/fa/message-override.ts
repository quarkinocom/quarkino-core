/** Persian catalog — an operator's overrides of the system's messages (#20 D14, ADR D-012 C). */
export const faMessageOverride: Readonly<Record<string, string>> = {
  "message_override.unknown_locale": "«{locale}» زبانی نیست که این سامانه بشناسد.",
  "message_override.unknown_key": "پیام سامانه‌ای با کلید «{key}» وجود ندارد.",
  "message_override.not_found": "پیام «{key}» در {locale} جایگزینی ندارد.",
  "message_override.blank": "پیام نمی‌تواند خالی باشد.",
  "message_override.too_long": "پیام حداکثر می‌تواند {max} نویسه باشد.",
  "message_override.placeholders":
    "پیام باید دقیقاً این جای‌نگهدارها را، هر یک در آکولاد، داشته باشد: {expected}. این پیام دارد: {given}.",
  "message_override.markup": "پیام نمی‌تواند < یا > داشته باشد.",
  "message_override.limit":
    "این سامانه هم‌اکنون {max} جایگزین دارد، بیشترین شماری که می‌تواند نگه دارد. نخست یکی را بردارید.",
  "message_override.instance_only":
    "پیام‌های سامانه از آنِ کل سامانه‌اند. برای دیدن یا تغییر آن‌ها به سطح سامانه بروید.",
};
