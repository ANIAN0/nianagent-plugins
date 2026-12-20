import { trackBackgroundWrite } from "./workbench-requests";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { redactSensitive } from "../../../../packages/plugin-app-kit/src/redact.mjs";

export function execGit({
  binary,
  args,
  cwd,
  signal,
  env,
  timeoutMs,
  onQuiesce,
  maxStdoutBytes,
  maxStderrBytes,
}) {
  if (!["git", "gh"].includes(binary)) throw new Error("仅支持 Git 和 GitHub CLI。");
  const environment = { ...process.env, ...env };
  for (const name of Object.keys(environment)) {
    if (name.startsWith("MOON_")) delete environment[name];
  }
  return new Promise((resolve, reject) => {
    const abort =
      onQuiesce === "keep"
        ? undefined
        : AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
    abort?.throwIfAborted();
    const windows = process.platform === "win32";
    const child = spawn(binary, args, {
      cwd,
      windowsHide: true,
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !windows,
    });
    let stopping;
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (!windows) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (e) {
          if (e.code !== "ESRCH") child.kill("SIGKILL");
        }
        return;
      }
      stopping = new Promise((done) => {
        const killer = spawn(
          process.env.SystemRoot + "\\System32\\taskkill.exe",
          ["/PID", String(child.pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
        killer.once("error", () => {
          child.kill();
          done();
        });
        killer.once("close", (code) => {
          if (code) child.kill();
          done();
        });
      });
    };
    abort?.addEventListener("abort", stop, { once: true });
    let stdout = Buffer.alloc(0),
      stderr = Buffer.alloc(0);
    child.stdout.on("data", (chunk) => {
      stdout = Buffer.concat([stdout, chunk]).subarray(-maxStdoutBytes);
    });
    child.stderr.on("data", (chunk) => {
      stderr = Buffer.concat([stderr, chunk]).subarray(-maxStderrBytes);
    });
    child.once("error", reject);
    child.once("close", async (code) => {
      abort?.removeEventListener("abort", stop);
      await stopping;
      if (abort?.aborted) return reject(abort.reason);

      resolve({
        code,
        stdout: stdout.toString(),
        stderr: redactSensitive(stderr.toString()),
      });
    });
  });
}

export function createTasks(moduleId) {
  const keys = new Set();
  const active = new Map();
  const recent = new Map();
  return {
    get: (id) => active.get(id) ?? recent.get(id),
    run({ key, execute }) {
      if (keys.has(key)) throw new Error("该仓库已有进行中的任务。");
      keys.add(key);
      const id = randomUUID();
      const controller = new AbortController();
      const { signal } = controller;
      const done = trackBackgroundWrite(moduleId, Promise.resolve().then(() => execute({ signal })))
        .then(
          (result) => ({ phase: "done", result }),
          (error) => ({
            phase: signal.aborted ? "cancelled" : "failed",
            error: redactSensitive(error.message),
          }),
        )
        .finally(() => {
          keys.delete(key);
          active.delete(id);
          recent.set(id, task);
          if (recent.size > 100) recent.delete(recent.keys().next().value);
        });
      const task = { id, done, cancel: () => controller.abort() };
      active.set(id, task);
      return task;
    },
  };
}
