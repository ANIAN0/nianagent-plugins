import { posix } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";
import { workbenchInputs } from "./workbench-inputs.mjs";

// Relative source imports that do not appear as workspace links in pnpm.
const sourceImports = new Map([
  ["apps/workbench", workbenchInputs.filter((path) => path.startsWith("packages/"))],
  ["packages/plugin-apps/decide", ["packages/plugin-app-kit"]],
  ["packages/plugin-apps/file-workbench", ["packages/workbench-shared"]],
  ["packages/plugin-apps/media-library", ["packages/plugin-app-kit", "packages/workbench-shared"]],
  ["packages/plugin-apps/memos", ["packages/workbench-shared"]],
  ["packages/plugin-apps/screen-pin", ["packages/workbench-shared"]],
]);

// These files select, check or publish artifacts. They are not bundled into them.
const metadata = new Set([
  "AGENTS.md", "README.md", ".gitignore", "moon.plugins.json", ".github/workflows/ci.yml",
  "package.json", "pnpm-lock.yaml", "scripts/build-catalog.mjs", "scripts/catalog-inputs.mjs",
  "scripts/check-plugins.mjs", "scripts/plugin-dependencies.mjs", "scripts/workbench-inputs.mjs",
  "scripts/build-local-artifact.mjs", "scripts/asset-upload.mjs", "scripts/session-hook.mjs",
]);

function globalInputs({ importers, packages, snapshots, ...settings }) {
  return settings;
}

// The root package runs CI and release scripts. The backend bundler is checked separately.
function rootInputs({ scripts, devDependencies, ...settings }) {
  return settings;
}

export function catalogChanges({ changes, before, after, oldRoot, newRoot }) {
  const paths = new Set(changes);
  const global = changes.find((path) =>
    !metadata.has(path) && !/^scripts\/[^/]+\.test\.mjs$/.test(path) &&
    !/^(plugins|packages|apps\/workbench|vendor|tools)\//.test(path) &&
    path !== "scripts/build-plugin-app.mjs" && path !== "scripts/package-plugin.mjs"
  );
  if (global) return () => global;
  if (paths.has("package.json") && !equal(rootInputs(oldRoot), rootInputs(newRoot)))
    return () => "package.json";
  if (after.lockfileVersion !== "9.0" || !equal(globalInputs(before), globalInputs(after)))
    return () => "pnpm-lock.yaml";

  // Follow the current graph. A removed or retargeted edge changes its parent,
  // so we only need to descend through identical importers and snapshots.
  return function changedInput(directory, { manifestOnly = false, sharedStyle = false } = {}) {
    const backend = directory.startsWith("packages/plugin-apps/");
    if (directory !== "apps/workbench" && paths.has("scripts/package-plugin.mjs"))
      return "scripts/package-plugin.mjs";
    if (backend && paths.has("scripts/build-plugin-app.mjs")) return "scripts/build-plugin-app.mjs";
    if (sharedStyle && changes.some((path) => path.startsWith("packages/plugin-style/")))
      return "packages/plugin-style";
    const visited = new Set();

    function workspace(dir) {
      if (visited.has(dir)) return;
      visited.add(dir);
      const source = changes.find((path) => path.startsWith(dir + "/"));
      if (source || manifestOnly) return source;
      const node = after.importers[dir];
      if (!node || !equal(node, before.importers[dir])) return "pnpm-lock.yaml: " + dir;
      for (const input of sourceImports.get(dir) ?? []) {
        const reason = workspace(input);
        if (reason) return reason;
      }
      return dependencies(node, dir);
    }

    function dependencies(node, dir) {
      for (const group of ["dependencies", "devDependencies", "optionalDependencies"]) {
        for (const [name, ref] of Object.entries(node[group] ?? {})) {
          const version = typeof ref === "string" ? ref : ref.version;
          const reason = version.startsWith("link:")
            ? workspace(posix.join(dir, version.slice(5)))
            : external(name, version);
          if (reason) return reason;
        }
      }
    }

    function external(name, version) {
      const full = name + "@" + version;
      // Aliased dependencies may already contain the real package name.
      const key = Object.hasOwn(after.snapshots, full) ? full : version;
      if (visited.has(key)) return;
      visited.add(key);
      const snapshot = after.snapshots[key];
      const id = key.split("(", 1)[0];
      const pkg = after.packages[id];
      if (!snapshot || !pkg || !equal(snapshot, before.snapshots[key]) || !equal(pkg, before.packages[id]))
        return "pnpm-lock.yaml: " + id;
      const file = pkg.resolution?.tarball;
      if (file?.startsWith("file:") && paths.has(file.slice(5))) return file.slice(5);
      return dependencies(snapshot, ".");
    }

    const reason = workspace(directory);
    if (reason || !backend) return reason;
    const bundler = after.importers["."].devDependencies?.rolldown;
    if (!bundler || !equal(bundler, before.importers["."].devDependencies?.rolldown))
      return "pnpm-lock.yaml: rolldown";
    return external("rolldown", bundler.version);
  };
}
