// A missing declaration may be supplied by the other half of a plugin.
// An explicit empty list is a declaration and must agree with its peer.
export function collectPluginDependencies(entries) {
  const declarations = new Map();
  for (const { dir, moon } of entries) {
    const { id, dependencies } = moon;
    if (dependencies === undefined) continue;
    if (!Array.isArray(dependencies) ||
        !dependencies.every((dep) => typeof dep === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(dep)))
      throw new Error(`${dir}/package.json 的 moon.dependencies 无效`);
    const names = [...new Set(dependencies)].sort();
    const previous = declarations.get(id);
    if (previous && JSON.stringify(previous.names) !== JSON.stringify(names))
      throw new Error(`插件 ${id} 的 moon.dependencies 冲突：${previous.dir} [${previous.names.join(", ")}]，${dir} [${names.join(", ")}]`);
    declarations.set(id, { dir, names });
  }
  // Match the host's published catalog contract before producing any artifacts.
  for (const [id, { dir, names }] of declarations) {
    if (names.some((dep) => dep !== "moon-workbench" || dep === id))
      throw new Error(`${dir}/package.json 声明了宿主不支持的插件依赖 [${names.join(", ")}]`);
  }
  return Object.fromEntries([...declarations]
    .filter(([, entry]) => entry.names.length)
    .map(([id, entry]) => [id, entry.names]));
}
