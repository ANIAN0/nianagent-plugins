import { business } from "./business.mjs"
import { monitorOperations } from "./contract.mjs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { readdirSync } from "node:fs";

export const entry = "host.mjs";
const exe = "moon-pet-overlay.exe";
const characters = readdirSync(join(import.meta.dirname, "characters"), {
  recursive: true, withFileTypes: true,
}).filter((item) => item.isFile()).map((item) =>
  join(item.parentPath, item.name).slice(import.meta.dirname.length + 1).replaceAll("\\", "/")
).sort();
export const assets = process.platform === "win32" ? [exe, ...characters] : characters;

export function prepareAssets() {
  if (process.platform !== "win32") return {};
  const native = join(import.meta.dirname, "native");
  const target = join(import.meta.dirname, "../../../.dev/pet-overlay-native");
  execFileSync("cargo", [
    "build", "--release", "--locked", "--manifest-path", join(native, "Cargo.toml"),
    "--target-dir", target,
  ], { stdio: "inherit", windowsHide: true });
  return { [exe]: join(target, "release", exe) };
}

export const operations = {
  ...monitorOperations,
  ...business.operations,
}
export const piTools = business.piTools
