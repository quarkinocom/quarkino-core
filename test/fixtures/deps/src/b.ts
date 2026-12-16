import type { Shape } from "./a.js";

export const b = (): string => (({ name: "b" }) satisfies Shape).name;
