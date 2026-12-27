/**
 * Persian catalogue of the `helpdesk` module (#182). A key nothing names is
 * refused (`message-key-reachability`), so each one here is thrown somewhere.
 */
export const faHelpdesk: Readonly<Record<string, string>> = {
  // #182 C3: appending a message.
  "helpdesk.conversation_not_found": "گفتگو پیدا نشد.",
  "helpdesk.follow_up_not_closed": "این درخواست هنوز باز است؛ پاسخ خود را در همان بنویسید.",
  "helpdesk.closed_read_only": "این گفتگو بسته شده است و چیزی به آن افزوده نمی‌شود.",
  "helpdesk.stale_reply":
    "پس از پیامی که به آن پاسخ دادید، کس دیگری پاسخ داده است. پیام‌های تازه را بخوانید و دوباره بفرستید.",
  "helpdesk.message_id_taken": "این شناسهٔ پیام از قبل برای پیام دیگری به کار رفته است.",
  // #182 C5a: the presence limit.
  "helpdesk.rate_limited": "درخواست‌ها برای این گفتگو بیش از حد است. کمی بعد دوباره تلاش کنید.",
  // #182 C5b: the operator's writes.
  "helpdesk.already_claimed": "کس دیگری زودتر این گفتگو را برداشت.",
  "helpdesk.not_assigned_to_you": "این گفتگو به شما واگذار نشده است.",
  "helpdesk.transfer_not_allowed":
    "فقط گفتگوی زنده‌ای را که خودتان پاسخ می‌دهید می‌توانید واگذار کنید؛ واگذاری هر چیز دیگر مجوز واگذاری می‌خواهد.",
  "helpdesk.transfer_note_required": "هنگام انتقال گفتگو به تیم دیگر، دلیلش را بنویسید.",
  "helpdesk.assignee_not_eligible":
    "این شخص نمی‌تواند روی این گفتگو کار کند: باید اینجا مجوز کار در میز پشتیبانی داشته باشد و عضو تیم آن باشد.",
  "helpdesk.department_inactive": "این تیم از تیم‌های فعال این سازمان نیست.",
  "helpdesk.cross_organization_write":
    "این گفتگو از آنِ سازمان دیگری است؛ فقط کارکنان خود آن سازمان می‌توانند این کار را بکنند.",
  "helpdesk.conflict":
    "این پس از خواندن شما تغییر کرده است. دوباره بخوانید و سپس تغییرتان را بدهید.",
  "helpdesk.invalid_transition": "تیکت نمی‌تواند از {from} به {to} برود.",
  "helpdesk.ticket_not_found": "این گفتگو تیکت ندارد.",
  "helpdesk.message_not_found": "پیام پیدا نشد.",
  "helpdesk.not_message_author": "فقط نویسندهٔ این یادداشت می‌تواند آن را تغییر دهد.",
  "helpdesk.note_not_editable": "فقط یادداشت را می‌توان تغییر داد، و فقط تا ده دقیقه پس از نوشتنش.",
  "helpdesk.message_not_redactable":
    "این پیام متنی برای حذف ندارد: یک رویداد است، یا پیش‌تر حذف شده است.",
  "helpdesk.requester_not_found": "هیچ مشتری شناخته‌شده‌ای در این‌جا این شناسه را ندارد.",
  "helpdesk.bulk_params_invalid": "اقدام {action} به این مقدار نیاز دارد.",
  // #182 C5b: the desk's sidebar entry.
  "helpdesk.nav.desk": "پشتیبانی",
  "helpdesk.nav.settings": "تنظیمات پشتیبانی",

  // #182 C6: the requester's tickets and guest links.
  "helpdesk.guest_link_invalid":
    "این پیوند دیگر درخواستی را باز نمی‌کند. از تیم پشتیبانی پیوند تازه بخواهید.",
  "helpdesk.guest_tickets_off": "اینجا درخواست بدون حساب کاربری پذیرفته نمی‌شود. لطفاً وارد شوید.",
  "helpdesk.attachment_not_usable":
    "فایلی را نمی‌توان با این پیام فرستاد: آن را دوباره برای همین درخواست بارگذاری کنید.",

  // #182 C8: routing, the heartbeat and a team's settings.
  "helpdesk.routing_strategy_unknown":
    "«{strategy}» روش واگذاری‌ای نیست که این پشتیبانی ارائه می‌کند. یکی از روش‌های فهرست‌شده را انتخاب کنید.",
  "helpdesk.heartbeat_too_frequent":
    "اعلام حضور حداکثر هر ۱۰ ثانیه یک بار پذیرفته می‌شود. فاصله‌ای را که میز کار اعلام کرده رعایت کنید.",

  // #182 C11: canned replies and the operator's guest link.
  "helpdesk.canned_reply_not_found": "پاسخ آماده پیدا نشد.",
  "helpdesk.canned_shortcut_taken":
    "این میان‌بر را پاسخ دیگری به کار برده است. میان‌بر دیگری انتخاب کنید.",
  "helpdesk.canned_team_needs_shared": "فقط پاسخ مشترک را می‌توان به یک تیم محدود کرد.",
  "helpdesk.canned_reply_too_long":
    "با پر شدن جای‌نماها، این پیام از اندازهٔ مجاز یک پیام بلندتر می‌شود. کوتاهش کنید.",
  "helpdesk.not_a_guest_ticket":
    "این گفت‌وگو تیکتِ یک مهمان نیست: درخواست‌کننده با ورود به حساب خود آن را می‌خواند.",
  "helpdesk.guest_link_not_sent":
    "پیوند تازه با ایمیل فرستاده نشد، پس پیوند پیشین هنوز کار می‌کند. بعداً دوباره تلاش کنید.",
  // #183 D2: the chat widget's admin, and a visitor's identity.
  "helpdesk.widget_not_found": "ابزارک گفتگو پیدا نشد.",
  "helpdesk.widget_revoked": "این ابزارک گفتگو باطل شده است و دیگر نمی‌توان آن را تغییر داد.",
  "helpdesk.widget_config_invalid": "برخی از تنظیمات این ابزارک نیاز به بررسی دارد.",
  "helpdesk.widget_name_blank": "برای ابزارک نامی بنویسید.",
  "helpdesk.widget_department_invalid": "این یکی از تیم‌های فعال سازمان نیست.",
  "helpdesk.widget_origin_invalid":
    "دقیقاً یک سایت بنویسید: https://، نام میزبان و در صورت نیاز درگاه، بدون مسیر، بدون نویسهٔ عام و بدون http ساده.",
  "helpdesk.widget_field_duplicate": "دو فیلد فرم این کلید را دارند.",
  "helpdesk.widget_field_options":
    "فیلد انتخابی به گزینه‌هایش نیاز دارد و فقط فیلد انتخابی گزینه می‌پذیرد.",
  "helpdesk.visitor_token_invalid": "این گفتگو را نمی‌توان ادامه داد. گفتگوی تازه‌ای آغاز کنید.",
  "helpdesk.origin_not_allowed": "این سایت اجازهٔ استفاده از این ابزارک گفتگو را ندارد.",
  "helpdesk.visitor_linked_elsewhere":
    "این گفتگوها به حساب دیگری تعلق دارند. با همان حساب وارد شوید یا گفتگوی تازه‌ای آغاز کنید.",
  "helpdesk.visitor_start_limited":
    "گفتگوهای تازه از این نشانی بیش از حد است. یک دقیقهٔ دیگر دوباره تلاش کنید.",
  // #183 D5: chat capacity and a team's chat settings.
  "helpdesk.over_capacity":
    "شما هم‌اکنون {capacity} گفتگو را پاسخ می‌دهید که سقف شماست. پیش از برداشتن گفتگوی دیگر، یکی را به پایان برسانید.",
  "helpdesk.office_hours_invalid":
    "این ساعت‌های کاری خوانا نیست. منطقهٔ زمانی، روزهای هفته و هر بازه را بررسی کنید.",
  // #182 C13: the back office's search box.
  "helpdesk.search.group": "پشتیبانی",
  "helpdesk.search.ticket_title": "تیکت #{number}: {subject}",
  "helpdesk.search.conversation_title": "گفتگو با {name}",
  "helpdesk.search.no_name": "بدون نام",
  "helpdesk.search.conversation_open": "باز",
  "helpdesk.search.conversation_closed": "بسته",
  "helpdesk.search.status.new": "جدید",
  "helpdesk.search.status.open": "باز",
  "helpdesk.search.status.pending": "در انتظار پاسخ مشتری",
  "helpdesk.search.status.on_hold": "معلق",
  "helpdesk.search.status.solved": "حل‌شده",
  "helpdesk.search.status.closed": "بسته",
  // #183 D6: a chat's end, transfer and conversion.
  "helpdesk.chat_not_live": "در این گفت‌وگو اکنون گفتگوی زنده‌ای در جریان نیست.",
  "helpdesk.chat_transfer_refused":
    "این گفتگو در حال پیشنهاد به یک کارشناس است؛ پس از پاسخ او می‌توان آن را منتقل کرد.",
  "helpdesk.transfer_target_unavailable":
    "اکنون کسی در آنجا نمی‌تواند این گفتگو را بپذیرد: آفلاین یا دور است، به سقف خود رسیده یا اجازهٔ کار روی آن را ندارد. مقصد دیگری انتخاب کنید.",
  "helpdesk.ticket_exists": "این گفت‌وگو هم‌اکنون یک تیکت است.",
  // #183 D3: the chat widget's public API.
  "helpdesk.chat_already_open":
    "شما همین حالا گفتگوی بازی در اینجا دارید. در همان ادامه دهید یا پیش از آغاز گفتگوی دیگر آن را پایان دهید.",
  "helpdesk.chat_ended": "این گفتگو پایان یافته است. برای نوشتن دوباره، گفتگوی تازه‌ای آغاز کنید.",
  "helpdesk.chat_not_ended": "گفتگو را پس از پایانش می‌توان ارزیابی کرد.",
  "helpdesk.not_a_chat":
    "این گفتگو، گفتگوی زنده نیست: به درخواستی تبدیل شده که تیم با پیام به آن پاسخ می‌دهد.",
  "helpdesk.already_rated": "این گفتگو پیش‌تر ارزیابی شده است.",
  "helpdesk.offline_email_required":
    "اکنون کسی برای پاسخ در دسترس نیست. نشانی ایمیل خود را بگذارید تا در آنجا پاسخ دهیم.",
  "helpdesk.widget_feature_off": "این گفتگو چنین امکانی ندارد.",
  "helpdesk.transcript_address_fixed":
    "متن گفتگو به نشانی ایمیلی فرستاده می‌شود که پیش‌تر داده‌اید. برای استفاده از همان، این فیلد را خالی بگذارید.",
  "helpdesk.transcript_email_required": "نشانی ایمیلی را که متن گفتگو به آن فرستاده شود بنویسید.",
  "helpdesk.chat_not_open": "گفتگوی بازی برای دنبال کردن وجود ندارد.",
  "helpdesk.widget.transcript_you": "شما",
  "helpdesk.widget.transcript_support": "پشتیبانی",
  "helpdesk.transcript_account_no_email":
    "حساب شما نشانی ایمیلی برای فرستادن متن گفتگو ندارد. نخست در حساب خود یکی بیفزایید.",
  "helpdesk.transcript_awaits_answer":
    "متن گفتگو را پس از آنکه یکی از اعضای تیم در این گفتگو پاسخ داد می‌توان ایمیل کرد.",
  // #183 D7: typing, said live.
  "helpdesk.typing_too_frequent":
    "وضعیت نوشتن حداکثر هر ۲ ثانیه یک بار اعلام می‌شود. به نوشتن ادامه دهید؛ اعلام بعدی پذیرفته می‌شود.",
  // #183 D9: visitor bans.
  "helpdesk.ban_not_found": "مسدودسازی پیدا نشد.",
  "helpdesk.operator_not_found": "کارشناس پیدا نشد.",
  "helpdesk.visitor_not_found": "بازدیدکننده پیدا نشد.",
  "helpdesk.ban_invalid": "برخی از جزئیات این مسدودسازی نیاز به بررسی دارد.",
  "helpdesk.ban_expiry_past":
    "زمان پایانی در آینده انتخاب کنید، یا آن را خالی بگذارید تا مسدودسازی تا برداشتن آن بماند.",
  "helpdesk.ban_address_needs_end":
    "مسدودسازی یک نشانی یا یک شبکه باید پایان داشته باشد، حداکثر تا ۳۰ روز: ۱ ساعت، ۱ روز، ۱ هفته یا ۳۰ روز را انتخاب کنید. ممکن است افراد زیادی از یک نشانی استفاده کنند.",
  "helpdesk.ban_address_unknown":
    "نشانی این بازدیدکننده ثبت نشده است و نمی‌توان آن را مسدود کرد. تنها خود بازدیدکننده را مسدود کنید.",
};
