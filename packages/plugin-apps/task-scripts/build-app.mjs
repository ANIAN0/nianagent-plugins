import manifest from "./package.json" with { type: "json" };
export const operations = manifest.moon.operations;
export const entry = "host.mjs";
