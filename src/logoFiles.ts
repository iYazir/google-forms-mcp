import { readFileSync } from "node:fs";

// The assets folder sits next to both src/ and dist/.
const asset = (name: string) => readFileSync(new URL(`../assets/${name}`, import.meta.url));
export const png = asset("logo.png");
export const svg = asset("logo.svg");
