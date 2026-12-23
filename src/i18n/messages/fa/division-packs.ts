/**
 * کاتالوگ فارسی — بسته‌های تقسیمات: مکان‌هایی که یک نمونه زیر استان‌ها نصب می‌کند.
 */
export const faDivisionPacks: Readonly<Record<string, string>> = {
  "division_packs.not_found": "بسته‌ای با این کلید وجود ندارد.",
  "division_packs.busy": "این بسته در حال نصب یا حذف است. صبر کنید تا تمام شود.",
  "division_packs.requires":
    "ابتدا {packs} را نصب کنید: مکان‌های این بسته زیر مکان‌های آن قرار می‌گیرند.",
  "division_packs.not_installed": "این بسته نصب نشده است.",
  "division_packs.required_by":
    "ابتدا {packs} را حذف کنید: مکان‌های آن زیر مکان‌های این بسته قرار دارند.",
};
