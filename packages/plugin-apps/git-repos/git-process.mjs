export async function runGitProgram(exec, binary, args, options) {
  const { code, stdout, stderr } = await exec({
    binary,
    args,
    managed: true,
    timeoutMs: 600000,
    ...options,
    env: { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...options.env },
    outputMode: "tail",
    maxStdoutBytes: 65536,
    maxStderrBytes: 8192,
  });
  if (code !== 0)
    throw Object.assign(new Error(stderr.trim() || binary + " 执行失败"), {
      code,
      stderr,
    });
  return stdout.trim();
}
