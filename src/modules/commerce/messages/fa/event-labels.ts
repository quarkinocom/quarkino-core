/** Persian catalogue: the notification events' names, as the panel shows them (#20 D14). */
export const faCommerceEventLabels: Readonly<Record<string, string>> = {
  "commerce_event.cart.abandoned_reminder.label": "سبد خریدی رها شد",
  "commerce_event.cart.abandoned_reminder.description":
    "وقتی کسی کالایی در سبد خرید می‌گذارد و برنمی‌گردد. پیام بازاریابی است: تنها به مشتری‌ای فرستاده می‌شود که قانون اجازه می‌دهد یا خودش موافقت کرده است.",
  "commerce_event.catalog.favourite_back_in_stock.label":
    "یکی از علاقه‌مندی‌ها دوباره موجود شد (مشتری)",
  "commerce_event.catalog.favourite_back_in_stock.description":
    "وقتی محصولی که کسی به علاقه‌مندی‌ها افزوده دوباره موجود می‌شود. به هر یک از آن‌ها فرستاده می‌شود، جز کسانی که در فهرست انتظار همان محصول‌اند.",
  "commerce_event.catalog.favourite_price_drop.label": "یکی از علاقه‌مندی‌ها ارزان‌تر شد (مشتری)",
  "commerce_event.catalog.favourite_price_drop.description":
    "وقتی محصولی که کسی به علاقه‌مندی‌ها افزوده روز را ارزان‌تر از روز پیش به پایان می‌برد. به هر یک از آن‌ها فرستاده می‌شود.",
  "commerce_event.claim.ageing.label": "مرجوعی از موعدش گذشته (عملیات)",
  "commerce_event.claim.ageing.description":
    "وقتی یک مرجوعی بیش از حد تعیین‌شده در یک وضعیت می‌ماند. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.claim.finalised.label": "مرجوعی نهایی شد",
  "commerce_event.claim.finalised.description":
    "وقتی تکلیف یک مرجوعی روشن می‌شود. به مشتری فرستاده می‌شود، با مبلغ بازپرداخت و زمان رسیدنش.",
  "commerce_event.claim.raised.label": "درخواست مرجوعی ثبت شد",
  "commerce_event.claim.raised.description":
    "وقتی مشتری درخواست مرجوعی می‌دهد. برای تأیید دریافت درخواست به همان مشتری فرستاده می‌شود.",
  "commerce_event.claim.raised.ops.label": "درخواست مرجوعی ثبت شد (عملیات)",
  "commerce_event.claim.raised.ops.description":
    "وقتی درخواست مرجوعی تازه‌ای می‌رسد. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.claim.received.label": "کالای مرجوعی دریافت شد",
  "commerce_event.claim.received.description":
    "وقتی کالای مرجوعی می‌رسد و در انتظار بررسی است. به مشتری فرستاده می‌شود.",
  "commerce_event.claim.rejected.label": "مرجوعی رد شد",
  "commerce_event.claim.rejected.description":
    "وقتی مرجوعی پذیرفته نمی‌شود. به مشتری فرستاده می‌شود، با دلیل آن.",
  "commerce_event.commerce.exchange_rate.stale.label": "نرخ ارز کهنه شده (عملیات)",
  "commerce_event.commerce.exchange_rate.stale.description":
    "وقتی تازه‌ترین نرخ یک ارز کهنه‌تر از حد تعیین‌شده در تنظیمات است. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.commerce.order.discretionary_discount.label": "تخفیف دلخواه داده شد (عملیات)",
  "commerce_event.commerce.order.discretionary_discount.description":
    "وقتی اپراتور روی سفارشی قیمت دلخواه می‌گذارد. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.commerce.sale_rules.changed.label": "قواعد فروش تغییر کرد (عملیات)",
  "commerce_event.commerce.sale_rules.changed.description":
    "وقتی اپراتور قواعد فروش یک نوع محتوا را عوض می‌کند. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.commerce.shipping_rate.unquotable.label": "هزینهٔ ارسال قابل برآورد نیست (عملیات)",
  "commerce_event.commerce.shipping_rate.unquotable.description":
    "وقتی نرخ ارسالی به ارزی است که تبدیل نمی‌شود و گزینه‌اش هنگام خرید دیده نمی‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.commerce.stock.drift.label": "موجودی با دفتر انبار نمی‌خواند (عملیات)",
  "commerce_event.commerce.stock.drift.description":
    "وقتی عدد موجودی کالایی با دفتر جابه‌جایی‌هایش نمی‌خواند. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.commerce.stock.low.label": "موجودی رو به اتمام است (عملیات)",
  "commerce_event.commerce.stock.low.description":
    "وقتی موجودی کالایی به آستانهٔ کمبود یا پایین‌تر از آن می‌رسد. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.commerce.tax_rate.expiring.label": "نرخ مالیات رو به پایان است (عملیات)",
  "commerce_event.commerce.tax_rate.expiring.description":
    "وقتی یک نرخ مالیات رو به پایان است و نرخی جایش را نمی‌گیرد. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.customer.dormant_reminder.label": "مشتری‌ای مدت‌هاست خرید نکرده",
  "commerce_event.customer.dormant_reminder.description":
    "وقتی مشتری مدت زیادی خرید نکرده است. پیام بازاریابی است: تنها به مشتری‌ای فرستاده می‌شود که اجازهٔ آن هست.",
  "commerce_event.inventory.back_in_stock.label": "دوباره موجود شد (مشتری)",
  "commerce_event.inventory.back_in_stock.description":
    "وقتی محصولی دوباره موجود می‌شود. به کسانی که خواسته بودند باخبر شوند فرستاده می‌شود؛ به ترتیب درخواست و نه بیش از شمار موجودی.",
  "commerce_event.invoice.overdue.label": "سررسید فاکتور گذشته است",
  "commerce_event.invoice.overdue.description":
    "وقتی سررسید فاکتوری مهلت‌دار می‌گذرد و پرداخت نشده است. به خریدار فرستاده می‌شود.",
  "commerce_event.membership.allowance_low.label": "سهمیهٔ شما نزدیک به پایان است",
  "commerce_event.membership.allowance_low.description":
    "وقتی سهمیهٔ عضویت کسی نزدیک به پایان است. هر بار یک پیام به همان عضو فرستاده می‌شود.",
  "commerce_event.membership.auto_renew_off.label": "تمدید خودکار خاموش است",
  "commerce_event.membership.auto_renew_off.description":
    "وقتی عضوی تمدید خودکار را خاموش می‌کند. به همان عضو فرستاده می‌شود، با تاریخ پایان عضویت.",
  "commerce_event.membership.charge_failed.label":
    "برداشت هزینهٔ تمدید ناموفق بود و دوباره تلاش می‌شود",
  "commerce_event.membership.charge_failed.description":
    "وقتی برداشت هزینهٔ تمدید ناموفق است و دوباره تلاش می‌شود. به عضو فرستاده می‌شود، با تاریخ تلاش بعدی.",
  "commerce_event.membership.charge_failed_final.label": "تمدید انجام نشد",
  "commerce_event.membership.charge_failed_final.description":
    "وقتی پس از آخرین تلاش هزینهٔ تمدید برداشت نمی‌شود و دورهٔ مهلت آغاز می‌شود. به عضو فرستاده می‌شود و کارت دیگری می‌خواهد.",
  "commerce_event.membership.charge_upcoming.label": "هزینهٔ تمدید در راه است",
  "commerce_event.membership.charge_upcoming.description":
    "چند روز پیش از برداشت خودکار هزینهٔ تمدید. به عضو فرستاده می‌شود.",
  "commerce_event.membership.expired.label": "عضویت شما پایان یافت",
  "commerce_event.membership.expired.description":
    "وقتی دورهٔ مهلت یک عضویت بی‌تمدید پایان می‌یابد. به عضو فرستاده می‌شود.",
  "commerce_event.membership.expiring.label": "عضویت شما به‌زودی پایان می‌یابد",
  "commerce_event.membership.expiring.description":
    "چند روز پیش از پایان عضویت. به عضو فرستاده می‌شود.",
  "commerce_event.membership.grace_started.label": "عضویت شما در دورهٔ مهلت است",
  "commerce_event.membership.grace_started.description":
    "وقتی تاریخ پایان عضویت می‌گذرد و دورهٔ مهلت آغاز می‌شود. به عضو فرستاده می‌شود، با زمان قطع دسترسی.",
  "commerce_event.membership.granted.label": "عضویتی به شما داده شد",
  "commerce_event.membership.granted.description":
    "وقتی اپراتور بی‌دریافت پول به مشتری عضویت می‌دهد. به همان مشتری فرستاده می‌شود، با دلیل آن.",
  "commerce_event.membership.invoice_not_issued.ops.label":
    "تمدید پرداخت‌شده فاکتور ندارد (عملیات)",
  "commerce_event.membership.invoice_not_issued.ops.description":
    "وقتی هزینهٔ تمدید برداشت شده و فاکتورش صادر نشده است؛ دوباره تلاش می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.membership.mandate_changed.label": "کارتی که از آن برداشت می‌کنیم تغییر کرد",
  "commerce_event.membership.mandate_changed.description":
    "وقتی کارتی که هزینهٔ عضویت از آن برداشت می‌شود افزوده یا عوض می‌شود، یا دیگر قابل برداشت نیست. به عضو فرستاده می‌شود.",
  "commerce_event.membership.new_member.ops.label": "عضو تازه‌ای پیوست",
  "commerce_event.membership.new_member.ops.description":
    "وقتی کسی عضو می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.membership.not_activated.ops.label": "عضویت پرداخت‌شده فعال نشد (عملیات)",
  "commerce_event.membership.not_activated.ops.description":
    "وقتی پول عضویتی پرداخت شده ولی فعال نشده، چون خریدار طرح دیگری از همان دسته دارد. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.membership.renewal_failed.ops.label": "تمدیدی انجام نشد",
  "commerce_event.membership.renewal_failed.ops.description":
    "وقتی هزینهٔ یک تمدید پس از آخرین تلاش برداشت نمی‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.membership.renewed.label": "عضویت شما تمدید شد",
  "commerce_event.membership.renewed.description":
    "وقتی عضویتی تمدید می‌شود. به عضو فرستاده می‌شود، با تاریخ پایان تازه.",
  "commerce_event.membership.revoked.label": "عضویتی پس گرفته شد",
  "commerce_event.membership.revoked.description":
    "وقتی اپراتور عضویت اعطاشده‌ای را پس می‌گیرد. به عضو فرستاده می‌شود، با دلیل آن.",
  "commerce_event.order.cancelled.label": "سفارش لغو شد",
  "commerce_event.order.cancelled.description":
    "وقتی سفارشی لغو می‌شود. به مشتری فرستاده می‌شود؛ اگر پرداخت شده بود، با یادآوری بازپرداخت.",
  "commerce_event.order.confirmation.label": "تأیید سفارش",
  "commerce_event.order.confirmation.description":
    "وقتی سفارشی پرداخت می‌شود. به مشتری فرستاده می‌شود.",
  "commerce_event.order.delivered.label": "سفارش تحویل شد",
  "commerce_event.order.delivered.description":
    "وقتی سفارشی تحویل‌شده ثبت می‌شود. به مشتری فرستاده می‌شود.",
  "commerce_event.order.download_ready.label": "دانلود سفارش آماده است",
  "commerce_event.order.download_ready.description":
    "وقتی فایلی که بدون حساب خریده شده آماده است. به خریدار فرستاده می‌شود، با پیوند آن.",
  "commerce_event.order.edited.label": "سفارش ویرایش شد",
  "commerce_event.order.edited.description":
    "وقتی اپراتور سفارشی را پس از ثبت عوض می‌کند. به مشتری فرستاده می‌شود.",
  "commerce_event.order.handed_to_courier.label": "سفارش به پیک سپرده شد",
  "commerce_event.order.handed_to_courier.description":
    "وقتی سفارشی به پیک سپرده می‌شود. به مشتری فرستاده می‌شود.",
  "commerce_event.order.invoice_not_issued.ops.label": "سفارش پرداخت‌شده فاکتور ندارد (عملیات)",
  "commerce_event.order.invoice_not_issued.ops.description":
    "وقتی سفارشی پرداخت شده ولی فاکتورش صادرشدنی نیست، یا بدون فاکتور تمام شده است. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.order.out_for_delivery.label": "سفارش در راه تحویل است",
  "commerce_event.order.out_for_delivery.description":
    "وقتی سفارشی برای تحویل نهایی در راه است. به مشتری فرستاده می‌شود.",
  "commerce_event.order.paid.ops.label": "سفارش پرداخت‌شدهٔ تازه (عملیات)",
  "commerce_event.order.paid.ops.description":
    "وقتی سفارش تازه‌ای پرداخت می‌شود. به نشانی‌های عملیات فرستاده می‌شود.",
  "commerce_event.order.placed.label": "سفارش ثبت شد",
  "commerce_event.order.placed.description":
    "وقتی سفارشی ثبت می‌شود، پیش از پرداخت. به مشتری فرستاده می‌شود.",
  "commerce_event.order.refunded.label": "وجه سفارش بازگشت",
  "commerce_event.order.refunded.description":
    "وقتی پول سفارشی بازپرداخت می‌شود. به مشتری فرستاده می‌شود.",
  "commerce_event.order.shipped.label": "سفارش ارسال شد",
  "commerce_event.order.shipped.description":
    "وقتی سفارشی ارسال می‌شود. به مشتری فرستاده می‌شود، با کد رهگیری و زمان تقریبی رسیدن.",
  "commerce_event.order.state_changed.label": "وضعیت سفارش تغییر کرد (عمومی)",
  "commerce_event.order.state_changed.description":
    "وقتی سفارشی به وضعیتی می‌رود که در روند سفارش برایش این پیام تعیین شده است. به مشتری فرستاده می‌شود.",
  "commerce_event.order.unpaid_reminder.label": "سفارشی در انتظار پرداخت است",
  "commerce_event.order.unpaid_reminder.description":
    "وقتی سفارشی ثبت شده و هنوز پرداخت نشده است؛ در زمان‌های تعیین‌شده در تنظیمات و پیش از لغو خودکار. به مشتری فرستاده می‌شود.",
  "commerce_event.order.withdrawal.label": "درخواست انصراف دریافت شد",
  "commerce_event.order.withdrawal.description":
    "وقتی مشتری در مهلت قانونی از سفارش تحویل‌شده انصراف می‌دهد. برای تأیید دریافت درخواست به همان مشتری فرستاده می‌شود.",
  "commerce_event.reservation.expiring.label": "کالای نگه‌داشته‌شده به‌زودی آزاد می‌شود",
  "commerce_event.reservation.expiring.description":
    "وقتی کالایی که برای کسی نگه داشته شده به‌زودی آزاد می‌شود و هنوز خریده نشده است. به همان شخص فرستاده می‌شود.",
};
