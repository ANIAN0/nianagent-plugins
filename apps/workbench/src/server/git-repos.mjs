import { createPluginStorage } from "@moon/workbench-shared/plugin-storage.mjs";
import { activate as open } from "../../../../packages/plugin-apps/git-repos/host.mjs";
const file = "standalone-git-repos.json";
const initial = { revision: 0 };
export async function resolveSettings(settings) {
  if (settings.managed) return settings;
  const { storage } = createPluginStorage(settings.directory);
  const saved = await storage.readJson(file, initial);
  return {
    ...settings,
    revision: saved.revision,
    configuration: saved.configuration ?? settings.configuration,
  };
}
export async function activate(host) {
  const app = await open(host);
  const { managed } = host.settings;
  const { status } = app.operations;
  const object = (properties) => ({
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  return {
    ...app,
    operations: {
      ...app.operations,
      status: {
        ...status,
        async execute(...args) {
          const { value } = await status.execute(...args);
          return { value: { ...value, managed, revision: host.settings.revision ?? 0 } };
        },
      },
      saveWorkbenchConfiguration: {
        input: object({
          managed: { type: "boolean" },
          revision: { type: "integer", minimum: 0 },
          configuration: object({
            defaultScanDepth: { type: "integer", minimum: 1, maximum: 6 },
            readOnly: { type: "boolean" },
          }),
        }),
        async execute(data, ctx, signal) {
          const revision = host.settings.revision ?? 0;
          if (data.managed !== managed || data.revision !== revision)
            throw Object.assign(new Error("配置或连接已变化，请重新载入设置。"), { status: 409 });
          const state = await status.execute({}, ctx, signal);
          if (state.value.tasks.some((task) => task.running))
            throw Object.assign(new Error("保存配置会重载应用，请在仓库任务结束后保存。"), {
              status: 409,
            });
          if (managed) throw Object.assign(new Error("请通过 Moon 保存配置。"), { status: 424 });
          const saved = await host.storage.updateJson(
            file,
            initial,
            revision,
            () => ({ configuration: data.configuration }),
            { signal },
          );
          return { value: { revision: saved.revision } };
        },
      },
    },
  };
}
