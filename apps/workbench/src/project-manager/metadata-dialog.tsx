"use client";

import { useEffect, useState } from "react";
import { resolveEffectiveProjectContext } from "@moon/workbench-shared/moon-project-config.mjs";
import { Button } from "@/ui/button";
import { DialogFooter } from "@/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/ui/field";
import { Input } from "@/ui/input";
import { notifyToast } from "@/workbench/plugin-client";
import { ProjectDialog } from "./panel-controls";
import { invoke, type Project, type ProjectMetadata } from "./service";

type MoonProjectConfig = {
  exists: boolean;
  version: number;
  purpose: string;
  inheritGlobal: {
    instructions: boolean;
    skills: boolean;
    mcp: boolean;
  };
};

export function ProjectMetadataDialog({
  open,
  project,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  project?: Project;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [label, setLabel] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [purpose, setPurpose] = useState("");
  const [configExists, setConfigExists] = useState(false);
  const [inheritInstructions, setInheritInstructions] = useState(true);
  const [inheritSkills, setInheritSkills] = useState(true);
  const [inheritMcp, setInheritMcp] = useState(true);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [initialMeta, setInitialMeta] = useState({ label: "", tags: [] as string[] });
  const [initialConfig, setInitialConfig] = useState<MoonProjectConfig>();
  const [loadError, setLoadError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!open || !project) return;
    const label = project.metadata?.label ?? "";
    const tags = project.metadata?.tags ?? [];
    setLabel(label);
    setTagsText(tags.join(", "));
    setInitialMeta({ label, tags });
    setError("");
  }, [open, project]);

  useEffect(() => {
    if (!open || !project) return;
    setLoadError("");
    setInitialConfig(undefined);
    setPurpose("");
    setConfigExists(false);
    setLoadingConfig(project.available);
    if (!project.available) return;
    const controller = new AbortController();
    void invoke<MoonProjectConfig>("readMoonProjectConfig", {
      projectId: project.id,
    }, controller.signal)
      .then((cfg) => {
        if (controller.signal.aborted) return;
        const inheritGlobal = resolveEffectiveProjectContext(cfg);
        setInitialConfig({ ...cfg, inheritGlobal });
        setConfigExists(cfg.exists);
        setPurpose(cfg.purpose);
        setInheritInstructions(inheritGlobal.instructions);
        setInheritSkills(inheritGlobal.skills);
        setInheritMcp(inheritGlobal.mcp);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setLoadError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingConfig(false);
      });
    return () => controller.abort();
  }, [open, project, retry]);

  const tags = [...new Set(tagsText.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean))];
  const labelChanged = label.trim() !== initialMeta.label;
  const tagsChanged = JSON.stringify(tags) !== JSON.stringify(initialMeta.tags);
  const metaDirty = labelChanged || tagsChanged;
  const configDisabled = saving || loadingConfig || !initialConfig || !project?.available;
  const inheritPatch = {
    ...(inheritInstructions !== initialConfig?.inheritGlobal.instructions && { instructions: inheritInstructions }),
    ...(inheritSkills !== initialConfig?.inheritGlobal.skills && { skills: inheritSkills }),
    ...(inheritMcp !== initialConfig?.inheritGlobal.mcp && { mcp: inheritMcp }),
  };
  const purposeChanged = purpose.trim() !== initialConfig?.purpose;
  const configDirty = !configDisabled && (purposeChanged || Object.keys(inheritPatch).length > 0);

  async function save() {
    if (!project || saving || (!metaDirty && !configDirty)) return;
    setSaving(true);
    setError("");
    let metaSaved = false;
    try {
      if (metaDirty) {
        const saved = await invoke<ProjectMetadata>("updateProjectMetadata", {
          projectId: project.id,
          ...(labelChanged && { label: label.trim() }),
          ...(tagsChanged && { tags }),
        });
        setInitialMeta({ label: saved.label ?? "", tags: saved.tags ?? [] });
        metaSaved = true;
      }
      if (configDirty) {
        await invoke<MoonProjectConfig>("saveMoonProjectConfig", {
          projectId: project.id,
          ...(purposeChanged && { purpose: purpose.trim() }),
          ...(Object.keys(inheritPatch).length > 0 && { inheritGlobal: inheritPatch }),
        });
      }
      notifyToast(metaSaved && configDirty ? "本机标签与项目配置已保存" :
        metaSaved ? "本机标签已保存" : "项目配置已保存", { tone: "success" });
      onOpenChange(false);
      onSaved();
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setError(metaSaved ? "本机标签已保存，但 .moon-project.json 保存失败。" + reason : reason);
    } finally {
      setSaving(false);
    }
  }

  return (
    <ProjectDialog
      open={open}
      onOpenChange={(next) => {
        if (!saving) onOpenChange(next);
      }}
      title="工作区标签与项目配置"
    >
      {error && (
        <p role="alert" className="text-xs text-destructive wrap-anywhere">
          {error}
        </p>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="project-meta-label">显示别名</FieldLabel>
          <Input
            id="project-meta-label"
            value={label}
            disabled={saving}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={project?.name ?? "可选别名"}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="project-meta-tags">标签（逗号分隔）</FieldLabel>
          <Input
            id="project-meta-tags"
            value={tagsText}
            disabled={saving}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="例如：frontend, tauri, core"
          />
        </Field>
        {loadError && (
          <div role="alert" className="text-xs text-destructive wrap-anywhere">
            项目配置读取失败，仅可修改本机标签。{loadError}
            <Button variant="outline" size="sm" disabled={saving} onClick={() => setRetry((n) => n + 1)}>
              重试
            </Button>
          </div>
        )}
        <Field>
          <FieldLabel htmlFor="project-meta-purpose">
            项目用途（写入 .moon-project.json，供主 Bot 路由）
          </FieldLabel>
          <Input
            id="project-meta-purpose"
            value={purpose}
            disabled={configDisabled}
            onChange={(e) => setPurpose(e.target.value)}
            placeholder="例如：图片生成与提示词迭代、网页前端开发"
          />
        </Field>
        <Field>
          <FieldLabel>全局上下文继承策略（.moon-project.json）</FieldLabel>
          <div className="flex flex-col gap-2 rounded-md border border-border/60 p-2.5 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={inheritInstructions}
                disabled={configDisabled}
                onChange={(e) => setInheritInstructions(e.target.checked)}
              />
              <span>继承全局规则（AGENTS.md）</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={inheritSkills}
                disabled={configDisabled}
                onChange={(e) => setInheritSkills(e.target.checked)}
              />
              <span>继承全局 Skills（关闭后仅加载本项目 Skills）</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={inheritMcp}
                disabled={configDisabled}
                onChange={(e) => setInheritMcp(e.target.checked)}
              />
              <span>
                继承全局 MCP 服务
                {initialConfig && !configExists ? "（当前未创建配置文件，默认兼容继承）" : ""}
              </span>
            </label>
          </div>
        </Field>
      </FieldGroup>
      <DialogFooter>
        <Button
          variant="outline"
          className="h-8 text-xs"
          disabled={saving}
          onClick={() => onOpenChange(false)}
        >
          取消
        </Button>
        <Button
          className="h-8 text-xs"
          disabled={saving || loadingConfig || (!metaDirty && !configDirty)}
          onClick={() => void save()}
        >
          {saving ? "保存中…" : "保存"}
        </Button>
      </DialogFooter>
    </ProjectDialog>
  );
}
