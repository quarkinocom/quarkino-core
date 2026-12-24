import type { CouponRuleHandler } from "../types.js";

/**
 * A coupon rule type, held to its kind before a coupon's rules can name it
 * (M72 T72.4). A gate decides whether the coupon applies and an effect what it
 * takes off; each declares the config it reads, which the admin write path
 * validates a rule against (#828).
 */

const TYPE = /^[A-Z][A-Z0-9_]*$/;

export function defineCouponRule(handler: CouponRuleHandler): CouponRuleHandler {
  const name = `Coupon rule "${String(handler.type)}"`;
  if (typeof handler.type !== "string" || !TYPE.test(handler.type)) {
    throw new Error(`${name}: its type must be UPPER_SNAKE_CASE.`);
  }
  if (handler.kind === "gate") {
    if (typeof handler.evaluate !== "function") {
      throw new Error(`${name} is a gate and does not implement \`evaluate\`.`);
    }
  } else if (handler.kind === "effect") {
    if (typeof handler.apply !== "function") {
      throw new Error(`${name} is an effect and does not implement \`apply\`.`);
    }
  } else {
    throw new Error(`${name} declares kind "${String(handler.kind)}"; expected gate or effect.`);
  }
  if (typeof handler.config !== "object" || handler.config === null) {
    throw new Error(`${name} declares no config spec: its rules could not be validated (#828).`);
  }
  const settings = new Set(Object.keys(handler.config));
  for (const key of [...(handler.atLeastOneOf ?? []), ...(handler.increasing ?? []).flat()]) {
    if (!settings.has(key)) {
      throw new Error(`${name} relates the setting "${key}", which its config does not declare.`);
    }
  }
  for (const method of ["validate", "scope"] as const) {
    if (handler[method] !== undefined && typeof handler[method] !== "function") {
      throw new Error(`${name} declares a \`${method}\` that is not a function.`);
    }
  }
  return handler;
}
