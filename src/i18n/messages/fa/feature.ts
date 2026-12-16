/** Persian catalog — feature flags (M27 T27.9 batch D). */
export const faFeature: Readonly<Record<string, string>> = {
  "feature.not_found": "یافت نشد.",
  "feature.two_factor_required_by_policy":
    "ورود دومرحله‌ای طبق سیاست نقش مدیر الزامی است؛ پیش از غیرفعال‌کردن، سیاست را تغییر دهید.",
  "feature.unknown": 'قابلیت ناشناخته: "{key}".',
  "feature.core_cannot_disable": '"{key}" یک قابلیت هسته‌ای است و قابل غیرفعال‌سازی نیست.',
  "feature.has_active_dependents":
    'ابتدا این‌ها را غیرفعال کنید — به "{key}" وابسته‌اند: {dependents}.',
  "feature.missing_dependencies":
    'ابتدا این‌ها را فعال کنید — "{key}" به آن‌ها وابسته است: {dependencies}.',
};
