/** Persian catalog — cart & reservations (M27 T27.8 batch C). */
export const faCart: Readonly<Record<string, string>> = {
  "cart.not_found": "سبد خرید یافت نشد.",
  "cart.product_not_found": "محصول یافت نشد.",
  "cart.piece_unavailable_now": "این قطعه در حال حاضر قابل افزودن نیست.",
  "cart.piece_no_longer_available": "این قطعه دیگر در دسترس نیست.",
  "cart.piece_already_in_cart": "این قطعه از قبل در سبد خرید شماست.",
  "cart.variant_required": "مشخص کنید کدام گونه از این کالا را می‌خواهید.",
  // تعداد (#246). هیچ‌کدام عدد موجودی را نمی‌گوید.
  "cart.max_per_order": "از این کالا در هر سفارش حداکثر {max} عدد می‌شود خرید.",
  "cart.quantity_unavailable": "این تعداد از این کالا را نمی‌شود به سبد اضافه کرد.",
  "cart.line_not_found": "این کالا در سبد خرید شما نیست.",
  "cart.variant_retired":
    "«{title}» دیگر با گونه‌ای که در سبد شماست فروخته نمی‌شود. آن را حذف کنید یا گونهٔ دیگری انتخاب کنید.",
  "cart.reservations_disabled": "رزرو در حال حاضر غیرفعال است.",
  "cart.piece_unavailable_to_reserve": "این قطعه دیگر برای رزرو در دسترس نیست.",
  "cart.empty": "سبد خرید شما خالی است.",
  "cart.pieces_unavailable_to_reserve": "یک یا چند قطعه دیگر برای رزرو در دسترس نیستند.",
  // دورهٔ فروش (M55 T55.8)
  "cart.sale_not_started": "فروش این قطعه از {date} آغاز می‌شود.",
  "cart.sale_ended": "فروش این قطعه تا {date} بود.",
  // نگهبان‌های قیمت (M29 T29.9)
  "cart.pricing_disabled": "این فروشگاه در حال حاضر فروش ندارد.",
  "cart.currency_mismatch": "سبد خرید نمی‌تواند چند ارز را با هم داشته باشد ({currencies}).",
};
