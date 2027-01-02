import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const json = async path => JSON.parse(await readFile(path, "utf8"));
const { backends } = await json(join(root, "moon.plugins.json"));
const noop = () => {};

// Use isolated host services. Load each plugin's real entry
// and its tool wrappers, without starting a desktop overlay or a Social server.
async function socialProcess({ name }) {
  assert.equal(name, "social");
  const stdout = new PassThrough();
  const { promise: done, resolve } = Promise.withResolvers();
  stdout.write('{"state":"ready","token":"fixture","pid":1}\n');
  return { stdout, stderr: new PassThrough(), done, stop() { stdout.end(); resolve(); } };
}

for (const path of backends) {
  test(path, async t => {
    const source = join(root, path);
    const { moon } = await json(join(source, "package.json"));
    const load = file => import(pathToFileURL(join(source, file)));
    const { entry = "host.mjs" } = await load("build-app.mjs");
    const parent = join(root, ".dev");
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(join(parent, "contract-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    if (moon.id === "resource-monitor") {
      const url = pathToFileURL(join(source, "overlay-gateway.mjs"));
      const { createOverlayGateway } = await import(url);
      t.mock.module(url, { exports: {
        async createOverlayGateway(host) {
          return { ...await createOverlayGateway(host), start: noop };
        },
      } });
    }
    const { activate } = await load(entry);
    const host = {
      directory, configuration: moon.defaultConfiguration ?? {},
      scope: { guard: noop, onDispose: fn => t.after(fn) },
      emit: noop, onHotkey: () => noop, onClipboardText: () => noop, onOverlayAction: () => noop,
      overlayPanel: async () => {}, onDesktopInput: () => noop,
      storage: { readJson: async (_, fallback) => fallback, writeJson: noop },
      secrets: { migrateGroupOnce: async () => ({}), getGroup: async () => null },
      processes: { supervise: socialProcess },
      workbench: () => ({
        baseOperations: { status: { execute: noop } },
        resolvedBaseUrl: async () => { throw new Error("offline"); },
        close: noop, quiesce: noop, resume: noop,
      }),
    };
    const app = await activate(host);
    assert.equal(typeof app?.close, "function", moon.id + " 缺少 close()");
    t.after(() => app.close());
    for (const [name, definition] of Object.entries(moon.operations)) {
      const op = app.operations?.[name];
      assert.equal(typeof op?.execute, "function", name + " 缺少 execute()");
      if (definition.action?.preflight)
        assert.equal(typeof op.preflight, "function", name + " 缺少 preflight()");
    }
  });
}
