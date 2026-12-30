/** Persian catalog — orders (customer + admin) (M27 T27.8 batch C). */
export const faOrder: Readonly<Record<string, string>> = {
  "order.not_found": "سفارش پیدا نشد.",
  "order.field_option.line_kind": "انواع کالایی که این فروشگاه می‌فروشد",
  "order.line_kind_unknown": "نوع کالایی با نام «{kind}» در اینجا وجود ندارد.",
  "order.line_kind_unavailable":
    "اقلام از نوع «{kind}» فعلاً قابل فروش یا رسیدگی نیستند: قابلیتی که آن‌ها را ارائه می‌کند خاموش است.",
  "order.cancel_must_confirm": "لغو سفارش را تأیید کنید. سفارش‌ها یکی‌یکی لغو می‌شوند.",
  "order.deliveries_range_invalid":
    "روز اول و آخر را بدهید؛ روز آخر پیش از روز اول نباشد و بازه بیش از {days} روز نشود.",
  "order.refund_one_at_a_time": "سفارش‌ها را یکی‌یکی و از صفحهٔ خود هر سفارش بازپرداخت کنید.",
  "order.invoice_after_paid": "فاکتور پس از پرداخت سفارش در دسترس خواهد بود.",
  "order.invoice_not_issued_yet": "فاکتور این سفارش هنوز صادر نشده است.",
  "order.invalid_eta": "تاریخ تخمینی تحویل نامعتبر است.",
  "order.already_refunded": "این سفارش قبلاً بازپرداخت شده است.",
  "order.only_paid_refundable": "فقط یک سفارش پرداخت‌شده قابل بازپرداخت است.",
  "order.already_cancelled": "این سفارش پیش‌تر لغو شده است.",
  "order.already_completed": "این سفارش تکمیل شده و دیگر قابل لغو نیست.",
  "order.cancel_not_available":
    "این سفارش دیگر قابل لغو نیست. اگر کمک لازم دارید با ما تماس بگیرید.",
  "order.already_dispatched":
    "این سفارش قبلاً ارسال شده و دیگر قابل لغو نیست — لطفاً از فرایند مرجوعی استفاده کنید.",
  "order.invalid_status_transition":
    "سفارش نمی‌تواند از {from} به {to} برود. از اینجا می‌تواند به این‌ها برود: {allowed}.",
  // گردش‌کار داده‌محور (M29 T29.13)
  "order.state_retired": "این سفارش در وضعیتی است که دیگر وجود ندارد ({state}).",
  "order.transition_refused": "در حال حاضر این جابه‌جایی برای سفارش ممکن نیست.",
  "order.state_moved":
    "کس دیگری همین حالا وضعیت این سفارش را عوض کرد. صفحه را تازه کنید و دوباره تلاش کنید.",
  "order.transition_not_yours": "این کار از عهدهٔ شما روی این سفارش خارج است.",
  "order.transition_not_manual": "این جابه‌جایی خودکار انجام می‌شود، نه دستی.",
  "order.transition_capability_required": "اجازهٔ این جابه‌جایی را ندارید.",
  "order.already_paid": "این سفارش قبلاً پرداخت شده است.",
  "order.cancel_deposit_held":
    "برای این سفارش پیش‌تر پولی رسیده است، پس به‌عنوان پرداخت‌نشده لغو نمی‌شود. نخست باید تکلیف پول دریافت‌شده با فروشگاه روشن شود.",
  "order.refund_return_by_hand_first":
    "{amount} از این پرداخت را فقط می‌توان دستی پس داد. نخست آن را پس بدهید و ثبت کنید.",
  "order.cancel_refund_failed":
    "درگاه پرداخت بازگشت پول را تأیید نکرد، پس سفارش شما لغو نشد. با فروشگاه تماس بگیرید.",
  "order.cancel_reason_required": "دلیل لغو سفارش را بنویسید.",
  "order.cancel_receipt_waiting":
    "رسید پرداختی برای این سفارش در انتظار بررسی است. پیش از لغو سفارش، آن را تأیید یا رد کنید.",
  // --- خودِ گردش‌کار (مدیریت) ---------------------------------------------
  "order_workflow.no_initial_state": "گردش‌کار سفارش این فروشگاه وضعیت شروع ندارد.",
  "order_workflow.multiple_initial_states": "فقط یک وضعیت می‌تواند شروع باشد ({detail}).",
  "order_workflow.state_not_found": "چنین وضعیت سفارشی وجود ندارد: {key}.",
  "order_workflow.transition_not_found": "چنین جابه‌جایی‌ای وجود ندارد.",
  "order_workflow.state_in_use": "{count} سفارش در این وضعیت است — اول آن‌ها را جابه‌جا کنید.",
  "order_workflow.unreachable_state": "هیچ مسیری به «{detail}» نمی‌رسد — سفارش هرگز به آن نمی‌رسد.",
  "order_workflow.draft_move_required":
    "پیش‌نویس‌ها به جابه‌جایی «{move}» نیاز دارند: بدون آن هیچ پیش‌نویسی ثبت یا رها نمی‌شود و کالایش آزاد نمی‌شود.",
  "order_workflow.duplicate_edge": "این جابه‌جایی از قبل تعریف شده است ({detail}).",
  "order_workflow.invalid_graph": "این گردش‌کار منسجم نیست.",
  "order_workflow.invalid_key": "«{key}» کلید معتبری نیست (حروف کوچک، رقم و زیرخط).",
  "order_workflow.invalid_category": "این جزو دسته‌های وضعیت موجود نیست.",
  "order_workflow.unbacked_meaning": "وضعیت {state} می‌گوید سفارش‌هایش {promise} است، اما {reason}",
  "order_workflow_word.promise.paid": "پرداخت‌شده",
  "order_workflow_word.promise.refunded": "بازپرداخت‌شده",
  "order_workflow_word.effect_word.mark_paid": "ثبت تسویه روی سفارش (وضعیت پرداخت و زمان پرداخت)",
  "order_workflow_word.effect_word.refund_payment":
    "بازپرداخت مبلغ تسویه‌شده در درگاه، پیش از هر نوشتنی",
  "order_workflow_word.unbacked_move":
    "جابه‌جایی {move} به آن، اثر «{effect}» را ندارد. این اثر را به آن جابه‌جایی اضافه کنید یا وضعیت را تغییر دهید.",
  "order_workflow_word.unbacked_start":
    "همهٔ سفارش‌ها از همین وضعیت آغاز می‌شوند، پس اثر «{effect}» هرگز اجرا نمی‌شود. وضعیت را تغییر دهید یا سفارش‌ها را از وضعیت دیگری آغاز کنید.",
  "order_workflow_word.unbacked_entry":
    "سفارش می‌تواند مستقیم در آن ساخته شود، پس اثر «{effect}» هرگز اجرا نمی‌شود. وضعیت را تغییر دهید یا سفارشی را مستقیم در آن نسازید.",
  "order_workflow.unknown_effect": "اثر ناشناختهٔ گردش‌کار: {key}.",
  "order_workflow.unknown_event":
    "رویداد اعلان ناشناخته در «{key}»: این سامانه رویدادی به نام «{event}» نمی‌فرستد.",
  "order_workflow.effect_wrong_kind":
    "«{key}» یک اثر از نوع {kind} است و جای آن در {field} نیست — آن را به {home} منتقل کنید.",
  "order_workflow.unknown_capability": "دسترسی ناشناخته: {key}.",
  // --- برچسب وضعیت‌های پیش‌فرض --------------------------------------------
  "order_state.pending_payment": "در انتظار پرداخت",
  "order_state.paid": "پرداخت‌شده",
  "order_state.handed_to_courier": "تحویل پیک",
  "order_state.shipped": "ارسال‌شده",
  "order_state.out_for_delivery": "در مسیر تحویل",
  "order_state.delivered": "تحویل‌شده",
  "order_state.cancelled": "لغوشده",
  "order_state.refunded": "بازپرداخت‌شده",
  "order_move.finalise_draft": "نهایی‌شدن سفارش",
  "order_move.abandon_draft": "رهاکردن پیش‌نویس",
  "order_move.settle_payment": "دریافت پرداخت",
  "order_move.hand_to_courier": "تحویل به پیک",
  "order_move.ship": "ارسال سفارش",
  "order_move.out_for_delivery": "خروج برای تحویل",
  "order_move.deliver": "تحویل به مشتری",
  "order_move.cancel_unpaid": "لغو سفارش",
  "order_move.cancel_paid": "لغو سفارش",
  "order_move.refund": "بازپرداخت سفارش",
  // What a wallet statement calls the entries an order writes (M80 T80.3).
  "order.wallet_payment": "پرداخت سفارش",
  "order.wallet_refund": "بازپرداخت سفارش",
  "order.wallet_cashback": "کش‌بک",
  // چرا سفارشی لغو شد، آن‌طور که به مشتری گفته می‌شود: دلیلی آماده، نه یادداشت کارمند.
  "order.cancellation_reason.customer_request": "سفارش را خودتان لغو کردید",
  "order.cancellation_reason.out_of_stock": "یکی از کالاها دیگر موجود نیست",
  "order.cancellation_reason.payment_not_received": "پرداخت به‌موقع انجام نشد",
  "order.cancellation_reason.superseded": "سفارش تازه‌تری جای آن را گرفت",
  "order.cancellation_reason.shop_decision": "فروشگاه سفارش را لغو کرد",
};
