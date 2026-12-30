/**
 * Persian catalog — notification groups and the preference surface (M51).
 *
 * Its own domain file rather than lines appended to `notification.ts`: three
 * milestones write this directory at once, and two sessions adding a whole file
 * cannot conflict where two editing one file do.
 */
export const faNotificationPreferences: Readonly<Record<string, string>> = {
  // --- group labels and the sentence under each ----------------------------
  "notification.group.account_security": "امنیت حساب",
  "notification.group.account_security_hint":
    "کدهای ورود، دستگاه تازه‌ای روی حساب شما، و تغییر در شیوهٔ ورودتان. این پیام‌ها همیشه به شما می‌رسند.",
  "notification.group.money": "پرداخت‌ها و بازپرداخت‌ها",
  "notification.group.money_hint":
    "جابه‌جایی پول از حساب شما یا به آن، و پرداختی که انجام نشده است. این پیام‌ها همیشه به شما می‌رسند.",
  "notification.group.essential_delivery": "چیزهایی که حق شماست",
  "notification.group.essential_delivery_hint":
    "پیام‌هایی که خودِ آن چیز را می‌آورند — فایلی که بابتش پرداخت کرده‌اید، دعوت‌نامه‌ای که بدون آن نمی‌توانید بپذیرید. خاموش‌کردنشان کار را متوقف می‌کند، پس همیشه به شما می‌رسند.",
  "notification.group.order_lifecycle": "به‌روزرسانی سفارش",
  "notification.group.order_lifecycle_hint": "تأیید سفارش، ارسال، در مسیر تحویل و تحویل‌شدن آن.",
  "notification.group.case_progress": "پیشرفت پرونده",
  "notification.group.case_progress_hint": "حرکت پروندهٔ شما و بررسی مدارکی که فرستاده‌اید.",
  "notification.group.claim_progress": "پیشرفت مرجوعی و شکایت",
  "notification.group.claim_progress_hint":
    "مرجوعی یا شکایتی که ثبت کرده‌اید، در طول رسیدگی. مبلغ بازپرداخت‌شده ذیل پرداخت‌ها می‌آید.",
  "notification.group.community": "پاسخ‌ها و بازبینی",
  "notification.group.community_hint":
    "پاسخ به آنچه نوشته‌اید، و اینکه نظر یا تغییر نمایه‌تان منتشر شد یا نه.",
  "notification.group.membership_lifecycle": "عضویت",
  "notification.group.membership_lifecycle_hint": "آغاز، تمدید، مهلت و پایان عضویت شما.",
  "notification.group.membership_reminders": "یادآوری‌های عضویت",
  "notification.group.membership_reminders_hint":
    "یادآوری پیش از پایان عضویت، یا وقتی سهمیه‌ای رو به اتمام است.",
  "notification.group.organization_membership": "سازمان شما",
  "notification.group.organization_membership_hint":
    "نقش شما، عضویتتان، و پذیرفته‌شدن دعوت‌هایی که فرستاده‌اید.",
  "notification.group.enquiries": "درخواست‌ها",
  "notification.group.enquiries_hint": "تأیید رسیدن فرمی که فرستاده‌اید، و پاسخ به آن.",
  "notification.group.watchlist":
    "\u0641\u0647\u0631\u0633\u062a\u200c\u0647\u0627\u06cc \u0634\u0645\u0627",
  "notification.group.watchlist_hint":
    "\u0648\u0642\u062a\u06cc \u0686\u06cc\u0632\u06cc \u06a9\u0647 \u0646\u0634\u0627\u0646 \u06a9\u0631\u062f\u0647\u200c\u0627\u06cc\u062f \u0627\u0631\u0632\u0627\u0646\u200c\u062a\u0631 \u0634\u0648\u062f \u06cc\u0627 \u062f\u0648\u0628\u0627\u0631\u0647 \u0645\u0648\u062c\u0648\u062f \u0634\u0648\u062f.",
  "notification.group.stock_and_holds": "موجودی و رزرو",
  "notification.group.stock_and_holds_hint":
    "چیزی که منتظرش بودید موجود شد، یا رزروی نزدیک به انقضاست.",
  "notification.group.account_updates": "به‌روزرسانی‌های حساب",
  "notification.group.account_updates_hint":
    "پیام خوشامد، و مراحلی که کسی روی سابقه‌ای دربارهٔ شما تأیید کرده است.",
  "notification.group.marketing": "پیشنهادها و یادآوری‌ها",
  "notification.group.marketing_hint":
    "پیام‌هایی که شما را دوباره دعوت می‌کنند. تا روشنش نکنید خاموش است.",
  "notification.group.ops_security": "عملیات — امنیت",
  "notification.group.ops_security_hint":
    "ورودها، قفل‌شدن حساب‌ها، نشانی‌های مسدودشده و تغییرات ویژه روی این سامانه.",
  "notification.group.ops_commerce": "عملیات — بازرگانی",
  "notification.group.ops_commerce_hint":
    "سفارش‌ها، نرخ ارز، قواعد مالیاتی و موجودی، از دید پشتیبانی.",
  "notification.group.ops_platform": "عملیات — سکو",
  "notification.group.ops_platform_hint":
    "کانال‌های ارسال، هزینه، گزارش‌های زمان‌بندی‌شده، ترجمه و پردازش رسانه.",
  "notification.group.ops_inbox": "عملیات — صندوق ورودی",
  "notification.group.ops_inbox_hint":
    "چیزی از بیرون رسیده و به رسیدگی نیاز دارد: سرنخ، پرونده، یا گزارش.",

  // --- the preference surface's own refusals (M51 T51.2b) -----------------
  "notification.preference_invalid": "یک یا چند تنظیم اعلان قابل ذخیره نبود.",
  "notification.preference_unknown_group": "گروه اعلانی با این کلید وجود ندارد.",
  "notification.preference_unknown_channel": "این گروه اعلان روی آن کانال ارسال نمی‌شود.",
  "notification.preference_unknown_cadence": "یکی از آنی، ساعتی یا روزانه را انتخاب کنید.",
  "notification.preference_not_digestible":
    "این گروه همیشه در همان لحظه ارسال می‌شود و در خلاصه جمع نمی‌گردد.",
  "notification.preference_mandatory": "این گروه را نمی‌توان خاموش کرد. {reason}",
  "notification.group.account_security_reason":
    "کدهای ورود و هشدارهای حساب شما را می‌رساند، و کسی که به حساب شما راه پیدا کند نخست همین‌ها را خاموش می‌کند.",
  "notification.group.money_reason":
    "جابه‌جایی پول یا ناموفق‌بودن پرداخت را به شما خبر می‌دهد، و برداشت بی‌خبر نخستین نشانهٔ مشکل است.",
  "notification.group.essential_delivery_reason":
    "چیزی را می‌رساند که خودتان خواسته‌اید، مانند دانلودی که خریده‌اید یا یک دعوت‌نامه؛ بدون آن هرگز به دستتان نمی‌رسد.",
  "notification.group.ops_collaboration": "اشاره‌های هم‌تیمی‌ها",
  "notification.group.ops_collaboration_hint":
    "کسی در تیم در یادداشت داخلی یک رکورد شما را با @ صدا زده است.",
  // #182 C10: the support desk's operator notices, by account.
  "notification.group.support_desk": "میز پشتیبانی",
  "notification.group.support_desk_hint":
    "گفت‌وگوهایی که در میز پشتیبانی به شما سپرده می‌شود، و پاسخ درخواست‌کنندگان به آن‌ها.",
};
