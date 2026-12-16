import { c } from "./c.js";

export const d = (): number => (Math.random() > 2 ? c() : 0);
