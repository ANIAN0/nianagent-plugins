// Keep the portable dependency layout identical for local and catalog packages.
export function deployArgs(directory) {
  return [
    "--filter", "@moon/workbench", "deploy", "--prod", "--ignore-scripts",
    "--config.node-linker=hoisted", "--registry=https://registry.npmjs.org", directory,
  ];
}
