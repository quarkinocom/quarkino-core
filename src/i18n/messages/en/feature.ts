/** English catalog — feature flags (M27 T27.9 batch D). */
export const enFeature: Readonly<Record<string, string>> = {
  "feature.not_found": "Not found.",
  "feature.two_factor_required_by_policy":
    "Two-factor is required by an admin role policy; relax the policy before disabling it.",
  "feature.unknown": 'Unknown feature: "{key}".',
  "feature.core_cannot_disable": '"{key}" is a core feature and cannot be disabled.',
  "feature.has_active_dependents": 'Disable these first — they depend on "{key}": {dependents}.',
  "feature.missing_dependencies": 'Enable these first — "{key}" depends on them: {dependencies}.',
};
