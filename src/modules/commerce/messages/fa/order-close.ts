/**
 * بستن سفارش و بازگشایی آن (M50 T50.5a, #278).
 */
export const faOrderClose = {
  "order_close.already_closed": "این سفارش از پیش بسته شده است.",
  "order_close.not_closed": "این سفارش بسته نیست، پس چیزی برای بازگشایی وجود ندارد.",
  "order_close.not_finished": "این سفارش هنوز در جریان است ({state})، پس فعلاً بسته نمی‌شود.",
  "order_close.state_unknown":
    "این سفارش در وضعیتی است که گردش‌کار دیگر آن را نمی‌شناسد، پس بسته نمی‌شود.",
  "order_close.reopen_reason_required": "دلیل بازگشایی این سفارش را بنویسید.",
  "order_close.edit_closed":
    "این سفارش بسته شده و به یک دورهٔ تسویه‌شده تعلق دارد. برای هر ویرایشی نخست باید بازگشایی شود.",
} as const;
