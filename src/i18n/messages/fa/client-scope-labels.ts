/** Persian catalogue: the kernel's client scopes, as an operator picks them (#221). */
export const faKernelClientScopeLabels: Readonly<Record<string, string>> = {
  "kernel_client_scope.public_read.label": "خواندن عمومی، به حساب همین سرویس",
  "kernel_client_scope.public_read.description":
    "درخواست‌های GET و HEAD بی‌نام آن به حساب همین سرویس شمرده می‌شود، با سقف خودش (یا ۳۰۰ درخواست در دقیقه برای هر مسیر)، نه به حساب نشانی‌ای که از آن می‌آید. برای سرور فروشگاهی که از یک نشانی برای بازدیدکننده‌های زیادی می‌خواند. چیز دیگری نمی‌دهد: هیچ مسیری که بازدیدکننده خودش نتواند بخواند.",
};
