import { cp } from "node:fs/promises";
import { join } from "node:path";

// pnpm resolves file:vendor/... against the relocated lockfile during deploy.
// Stage only the workspace inputs and include the archives in the package
// copied by pnpm. Only node_modules is consumed from the resulting directory.
export async function deployArgs(root, stage) {
  const workspace = join(stage, "workspace");
  for (const path of [
    "package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml", "vendor",
    "apps/workbench/package.json", "packages/workbench-shared/package.json",
    "packages/workbench-shared/src",
  ]) {
    await cp(join(root, path), join(workspace, path), { recursive: true });
  }
  await cp(join(workspace, "vendor"), join(workspace, "apps/workbench/vendor"), { recursive: true });
  return [
    "--dir", workspace, "--filter", "@moon/workbench", "deploy", "--prod", "--ignore-scripts",
    "--config.node-linker=hoisted", "--registry=https://registry.npmjs.org", join(stage, "deploy"),
  ];
}
