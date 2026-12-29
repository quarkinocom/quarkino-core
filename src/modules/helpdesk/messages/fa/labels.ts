/** Persian catalogue: the helpdesk's settings, capabilities, event and feature, as the panel names them (#20 D14). */
export const faHelpdeskLabels: Readonly<Record<string, string>> = {
  "helpdesk_capability.helpdesk.assign": "واگذاری گفتگوهای پشتیبانی",
  "helpdesk_capability.helpdesk.configure": "پیکربندی میز پشتیبانی",
  "helpdesk_capability.helpdesk.moderate": "نظارت بر محتوای میز پشتیبانی",
  "helpdesk_capability.helpdesk.oversee": "دیدن همهٔ گفتگوهای پشتیبانی",
  "helpdesk_capability.helpdesk.reports": "خواندن گزارش‌های میز پشتیبانی",
  "helpdesk_capability.helpdesk.work": "کار در صف‌های میز پشتیبانی",
  "helpdesk_event.helpdesk.assigned.label": "گفتگوی پشتیبانی به شما واگذار شد",
  "helpdesk_event.helpdesk.assigned.description":
    "وقتی همکار یا مسیریابی گفت‌وگویی را به اپراتوری می‌سپارد؛ نه وقتی خودش آن را برداشته یا بازش کرده است. به همان اپراتور فرستاده می‌شود.",
  "helpdesk_event.helpdesk.chat_agent_replied.label": "پاسخ تازه در گفتگوی پشتیبانی",
  "helpdesk_event.helpdesk.chat_agent_replied.description":
    "وقتی اپراتور به گفت‌وگوی زنده‌ای پاسخ می‌دهد که مشتری بازش نکرده است. پس از ده ثانیه به دستگاه‌های مشتری و اگر خوانده نشد کمی بعد با ایمیل فرستاده می‌شود.",
  "helpdesk_event.helpdesk.chat_assigned.label": "گفتگوی پشتیبانی به شما سپرده شد",
  "helpdesk_event.helpdesk.chat_assigned.description":
    "وقتی همکار یا مسیریابی گفت‌وگوی زنده‌ای را به اپراتوری می‌سپارد؛ نه وقتی خودش آن را برداشته یا بازش کرده است. به همان اپراتور فرستاده می‌شود.",
  "helpdesk_event.helpdesk.chat_visitor_message.label": "بازدیدکننده در گفتگوی پشتیبانی نوشت",
  "helpdesk_event.helpdesk.chat_visitor_message.description":
    "وقتی بازدیدکننده در گفت‌وگوی زنده‌ای می‌نویسد که اپراتورش آن را نمی‌بیند. دست‌بالا هر ۳۰ ثانیه یک بار، به همان اپراتور فرستاده می‌شود.",
  "helpdesk_event.helpdesk.chat_waiting.label": "گفتگوی پشتیبانی در انتظار تیم شما",
  "helpdesk_event.helpdesk.chat_waiting.description":
    "وقتی گفت‌وگوی زنده‌ای در تیمی منتظر است و کسی آن را برنداشته است. دست‌بالا هر ۳۰ ثانیه یک بار، به اپراتورهای برخط همان تیم فرستاده می‌شود.",
  "helpdesk_event.helpdesk.guest_purge_notice.label":
    "گفتگوهای باز مهمان که پاک خواهند شد (عملیات)",
  "helpdesk_event.helpdesk.guest_purge_notice.description":
    "نزدیک ۳۰ روز پیش از حذف گفت‌وگوهای باز مهمان‌ها که مدت‌هاست خاموش مانده‌اند. به نشانی‌های عملیات همان سازمان فرستاده می‌شود.",
  "helpdesk_event.helpdesk.reply_waiting.label": "پاسخ پشتیبانی در انتظار شماست",
  "helpdesk_event.helpdesk.reply_waiting.description":
    "وقتی اپراتور به تیکت مشتری پاسخ می‌دهد و پاسخ خوانده نشده است. بی‌درنگ به دستگاه‌های مشتری و کمی بعد با ایمیل فرستاده می‌شود.",
  "helpdesk_event.helpdesk.reply_waiting_guest.label": "پاسخ پشتیبانی در انتظار شماست (مهمان)",
  "helpdesk_event.helpdesk.reply_waiting_guest.description":
    "وقتی اپراتور به تیکت یک مهمان پاسخ می‌دهد و پاسخ خوانده نشده است. کمی بعد با ایمیل به مهمان فرستاده می‌شود، با پیوند تازهٔ تیکت.",
  "helpdesk_event.helpdesk.requester_replied.label": "درخواست‌کننده پاسخ داد",
  "helpdesk_event.helpdesk.requester_replied.description":
    "وقتی مشتری در تیکتی می‌نویسد. دست‌بالا دقیقه‌ای یک بار، به اپراتوری که تیکت به او سپرده شده یا، تا وقتی کسی آن را ندارد، به تیمش فرستاده می‌شود.",
  "helpdesk_event.helpdesk.ticket_auto_solved.label":
    "تیکت پشتیبانی به‌خاطر بی‌پاسخ ماندن حل‌شده شد",
  "helpdesk_event.helpdesk.ticket_auto_solved.description":
    "وقتی تیکت مشتری حل‌شده ثبت می‌شود چون در مهلت تنظیمات پاسخی نداده است. به مشتری فرستاده می‌شود؛ با پاسخ او تیکت دوباره باز می‌شود.",
  "helpdesk_event.helpdesk.ticket_auto_solved_guest.label":
    "تیکت پشتیبانی به‌خاطر بی‌پاسخ ماندن حل‌شده شد (مهمان)",
  "helpdesk_event.helpdesk.ticket_auto_solved_guest.description":
    "وقتی تیکت یک مهمان حل‌شده ثبت می‌شود چون در مهلت تنظیمات پاسخی نداده است. به مهمان فرستاده می‌شود، با پیوند تازهٔ تیکت.",
  "helpdesk_event.helpdesk.ticket_received.label": "تیکت پشتیبانی دریافت شد",
  "helpdesk_event.helpdesk.ticket_received.description":
    "وقتی تیکت تازه‌ای باز می‌شود. به کسی که آن را باز کرده فرستاده می‌شود: مهمان شماره و پیوندش را با ایمیل می‌گیرد و مشتری پیامی در صندوق پیام خود.",
  "helpdesk_event.helpdesk.chat_transcript.label": "رونوشت گفت‌وگوی پشتیبانی",
  "helpdesk_event.helpdesk.chat_transcript.description":
    "وقتی بازدیدکننده نسخهٔ گفت‌وگوی زنده‌اش را با ایمیل می‌خواهد. به نشانی‌ای که داده فرستاده می‌شود.",
  "helpdesk_feature.helpdesk_chat.description":
    "بازدیدکنندگان سایت‌های سازمان‌ها از راه ابزارک جاسازی‌شده با پشتیبانان گفت‌وگو می‌کنند: ابزارک و حاضران را می‌بینند، گفت‌وگو را آغاز می‌کنند، می‌نویسند، پرونده می‌فرستند، آن را پایان می‌دهند و امتیاز می‌دهند.",
  "helpdesk_feature.helpdesk_chat.label": "گفت‌وگوی زندهٔ پشتیبانی",
  "helpdesk_feature.helpdesk_tickets.description":
    "درخواست‌کنندگان تیکت‌های پشتیبانی خود را باز می‌کنند، می‌خوانند و پاسخ می‌دهند: با ورود، در حساب خود، و به‌عنوان مهمان با پیوندی که برایشان ایمیل شده است.",
  "helpdesk_feature.helpdesk_tickets.label": "تیکت‌های پشتیبانی",
  "helpdesk_setting.group.helpdesk": "میز پشتیبانی",
  "helpdesk_setting.helpdesk_auto_close_days.label":
    "روزهایی که تیکت حل‌شدهٔ پشتیبانی پیش از بسته شدن قابل بازگشایی می‌ماند",
  "helpdesk_setting.helpdesk_chat_idle_minutes.label":
    "دقیقه‌هایی که گفت‌وگوی زنده می‌تواند بی‌پیام بماند پیش از آنکه پایان یابد",
  "helpdesk_setting.helpdesk_chat_idle_warning_minutes.label":
    "چند دقیقه پیش از پایان گفت‌وگوی بی‌پیام به بازدیدکننده هشدار داده شود",
  "helpdesk_setting.helpdesk_chat_reopen_minutes.label":
    "دقیقه‌هایی پس از پایان گفت‌وگو که پیام بازدیدکننده آن را دوباره باز می‌کند",
  "helpdesk_setting.helpdesk_email_delay_seconds.label":
    "ثانیه‌هایی که پاسخ کارشناس پیش از ایمیل به درخواست‌کننده صبر می‌کند",
  "helpdesk_setting.helpdesk_guest_link_days.label":
    "روزهایی که پیوند مهمان پشتیبانی گفتگویش را باز می‌کند",
  "helpdesk_setting.helpdesk_guest_tickets_enabled.label":
    "بازدیدکنندگان بدون حساب می‌توانند تیکت پشتیبانی باز کنند",
  "helpdesk_setting.helpdesk_intake_forms.label":
    "فرم‌هایی که ارسالشان تیکت پشتیبانی باز می‌کند (شناسهٔ فرم‌ها، هر کدام در یک خط)",
  "helpdesk_setting.helpdesk_link_visitor_on_sign_in.label":
    "پیوند گفت‌وگوهای بازدیدکننده به حسابی که با آن وارد می‌شود",
  "helpdesk_setting.helpdesk_pending_auto_solve_days.label":
    "روزهایی که تیکت در انتظار پشتیبانی پیش از حل‌شده شدن منتظر پاسخ می‌ماند (۰: هرگز)",
  "helpdesk_setting.helpdesk_push_preview.label":
    "نمایش چند واژهٔ نخست پیام بازدیدکننده در اعلان پوش کارشناس",
  "helpdesk_setting.helpdesk_retention_days.label":
    "روزهایی که گفتگوی بستهٔ پشتیبانی نگه داشته می‌شود (۳۰ یا بیشتر)",
  "helpdesk_setting.helpdesk_unrouted_visible_to.label":
    "چه کسی گفتگوهای پشتیبانیِ بدون دپارتمان را می‌بیند",
  "helpdesk_setting.helpdesk_unrouted_visible_to.option.agents": "همهٔ کارشناسان",
  "helpdesk_setting.helpdesk_unrouted_visible_to.option.leads": "فقط سرپرستان دپارتمان",
  "helpdesk_widget.category.desk": "پشتیبانی",
  "helpdesk_widget.mine.description": "گفتگوهای باز پشتیبانی که به شما واگذار شده‌اند.",
  "helpdesk_widget.mine.title": "واگذارشده به من",
  "helpdesk_widget.open.description": "گفتگوهای باز پشتیبانی که می‌توانید ببینید.",
  "helpdesk_widget.open.title": "گفتگوهای باز",
  "helpdesk_widget.unassigned.description":
    "گفتگوهای باز پشتیبانی که می‌توانید ببینید و به کسی واگذار نشده‌اند.",
  "helpdesk_widget.unassigned.title": "گفتگوهای واگذارنشده",
};
