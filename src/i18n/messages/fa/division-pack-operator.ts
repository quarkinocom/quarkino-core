/**
 * کاتالوگ فارسی — بسته‌های تقسیمات در خط فرمان و در دستور نصب:
 * `quarkino division-pack` و گام `divisionPack`.
 */
export const faDivisionPackOperator: Readonly<Record<string, string>> = {
  "division_packs.recipe.unknown":
    "بسته‌ای با کلید «{key}» وجود ندارد. این نسخه این بسته‌ها را دارد: {packs}.",
  "division_packs.cli.usage":
    "`division-pack` یکی از `list`، `install <key> [--adopt]` یا `uninstall <key> [--dry-run]` را می‌پذیرد، و `--locale <l>` برای زبان پاسخ.",
  "division_packs.cli.state.not_installed": "نصب نشده",
  "division_packs.cli.state.installed": "نصب شده",
  "division_packs.cli.state.update_available": "نسخهٔ {installed} نصب شده؛ نسخهٔ {version} موجود است",
  "division_packs.cli.state.installing": "در حال نصب",
  "division_packs.cli.state.uninstalling": "در حال حذف",
  "division_packs.cli.state.failed": "ناموفق: {error}",
  "division_packs.cli.listed": "{count} بستهٔ تقسیمات در این نسخه.",
  "division_packs.cli.installed":
    "✓ {key} {version} نصب شد: {created} مکان ساخته شد، {updated} به‌روز شد، {kept} همان‌طور که اپراتور گذاشته بود ماند، {dropped} دیگر در بسته نیست.",
  "division_packs.cli.uninstalled":
    "✓ {key} حذف شد: {deleted} مکان پاک شد و {retired} مکان بازنشسته شد چون هنوز چیزی به آن اشاره می‌کند. نام‌هایی که این بسته به {namesKept} استانِ موجودِ کشور داده بود می‌ماند.",
  "division_packs.cli.dry_run":
    "با حذف {key}، {deleted} مکان پاک و {retired} مکان بازنشسته می‌شود ({address} نشانی، {shippingZone} منطقهٔ ارسال و {promotion} طرح تخفیف به آن‌ها اشاره می‌کنند؛ {placeBelow} مکان دیگر زیر آن‌هاست). نام‌هایی که این بسته به {namesKept} استانِ موجودِ کشور داده بود می‌ماند. چیزی تغییر نکرد.",
  "division_packs.cli.refused": "✖ {key}: {reason}",
};
