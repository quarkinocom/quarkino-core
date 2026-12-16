/** English catalog — dashboard (M27 T27.9 batch D). */
export const enDashboard: Readonly<Record<string, string>> = {
  "dashboard.invalid_config_expected_a_json_object": "Invalid `config` — expected a JSON object.",
  "dashboard.unknown_widget": 'Unknown dashboard widget "{key}".',
  "dashboard.widget_forbidden": 'You do not have access to the "{widget}" widget.',
  "dashboard.widget_title_too_long": 'Widget "{widget}" title must be ≤ {max} characters.',
  "dashboard.widget_invalid_color": 'Widget "{widget}" color is not a valid color token.',
  "dashboard.widget_invalid_size": 'Widget "{widget}" size "{size}" is not one of {sizes}.',
  "dashboard.widget_duplicate": 'Widget "{widget}" appears more than once.',
  "dashboard.widget_no_config": 'Widget "{widget}" does not accept configuration.',
  "dashboard.widget_unknown_config_option": 'Widget "{widget}" has no config option "{option}".',
  "dashboard.widget_config_invalid": 'Widget "{widget}" config "{option}" {reason}.',
  "dashboard.widget_config_required": 'Widget "{widget}" config "{option}" is required.',
  "dashboard.too_many_widgets": "A dashboard may hold at most {max} widgets.",
};
