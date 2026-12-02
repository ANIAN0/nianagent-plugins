function clearBuildRoots(settings) {
  const hasTurbopack = settings.turbopack && typeof settings.turbopack === "object";
  delete settings.outputFileTracingRoot;
  delete settings.repoRoot;
  if (hasTurbopack) delete settings.turbopack.root;
  return hasTurbopack;
}

export function portableLauncher(source) {
  const declaration = /^const nextConfig = (\{[^\r\n]+\})[ \t]*\r?$/m;
  const match = declaration.exec(source);
  if (!match || !/^const dir\s*=/m.test(source)) {
    throw new Error("Next standalone 启动脚本结构有变，无法移除构建机路径。");
  }
  const settings = JSON.parse(match[1]);
  const hasTurbopack = clearBuildRoots(settings);

  // The generated launcher already sets dir to the installed app directory.
  const portable = [
    `const nextConfig = ${JSON.stringify(settings)}`,
    "nextConfig.outputFileTracingRoot = dir",
    "nextConfig.repoRoot = dir",
    ...(hasTurbopack ? ["nextConfig.turbopack.root = dir"] : []),
  ].join("\n");
  return source.replace(declaration, () => portable);
}

export function portableServerFiles(source) {
  const manifest = JSON.parse(source);
  const hasTurbopack = clearBuildRoots(manifest.config);
  manifest.config.outputFileTracingRoot = ".";
  manifest.config.repoRoot = ".";
  if (hasTurbopack) manifest.config.turbopack.root = ".";
  manifest.appDir = ".";
  manifest.relativeAppDir = ".";
  return JSON.stringify(manifest, null, 2) + "\n";
}
