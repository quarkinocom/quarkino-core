import type { ShippingRuleHandler } from "./types.js";

/**
 * A shipping rule type, held to its kind before a method's rules can name it
 * (M72 T72.4). A gate answers whether the method is offered and a rate what it
 * costs; a handler of either kind without its function would be a rule the
 * admin write path accepts and the quote cannot run.
 */

const TYPE = /^[a-z][a-z0-9_]*$/;

export function defineShippingRule(handler: ShippingRuleHandler): ShippingRuleHandler {
  const name = `Shipping rule "${String(handler.type)}"`;
  if (typeof handler.type !== "string" || !TYPE.test(handler.type)) {
    throw new Error(`${name}: its type must be lower snake_case.`);
  }
  if (handler.kind === "gate") {
    if (typeof handler.evaluate !== "function") {
      throw new Error(`${name} is a gate and does not implement \`evaluate\`.`);
    }
  } else if (handler.kind === "rate") {
    if (typeof handler.rate !== "function") {
      throw new Error(`${name} is a rate and does not implement \`rate\`.`);
    }
  } else {
    throw new Error(`${name} declares kind "${String(handler.kind)}"; expected gate or rate.`);
  }
  if (handler.validate !== undefined && typeof handler.validate !== "function") {
    throw new Error(`${name} declares a \`validate\` that is not a function.`);
  }
  for (const field of handler.fields ?? []) {
    if (field.fields?.some((item) => item.fields)) {
      throw new Error(`${name}: the items of its list "${field.key}" may not hold a list.`);
    }
  }
  for (const siblings of [
    handler.fields ?? [],
    ...(handler.fields ?? []).map((f) => f.fields ?? []),
  ]) {
    for (const field of siblings) {
      if (field.currencyKey && !siblings.some((other) => other.key === field.currencyKey)) {
        throw new Error(
          `${name}: "${field.key}" says its currency is in "${field.currencyKey}", which is not a field beside it.`,
        );
      }
    }
  }
  const keys = new Set((handler.fields ?? []).map((field) => field.key));
  for (const key of handler.atLeastOneOf ?? []) {
    if (!keys.has(key)) {
      throw new Error(`${name}: \`atLeastOneOf\` names "${key}", which is not one of its fields.`);
    }
  }
  return handler;
}
