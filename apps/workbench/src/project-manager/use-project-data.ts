import { useState, useEffect } from "react";
import { invoke, type Project, type Detail } from "./service";
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
export function useProjectData() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [target, setTarget] = useState(() =>
    typeof window === "undefined"
      ? ""
      : (new URLSearchParams(window.location.search).get("target") ?? ""),
  );
  const [version, setVersion] = useState(0);
  const [detail, setDetail] = useState<Detail>();
  const [detailError, setDetailError] = useState("");
  const [draft, setDraft] = useState("");
  const [listError, setListError] = useState("");
  const [loading, setLoading] = useState(true);

  const selected = projects.find((row) => row.id === target || row.aliases.includes(target));
  const projectId = selected?.id ?? "";
  const [inspecting, setInspecting] = useState(false);
  function select(id: string) {
    setTarget(id);
    setDetail(undefined);
    setDetailError("");
    setDraft("");
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    invoke<Project[]>("listProjects", {}, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setProjects(rows);
          setListError("");
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setListError(message(e));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [version]);

  useEffect(() => {
    if (!projectId) {
      setInspecting(false);
      return;
    }
    setInspecting(true);
    const controller = new AbortController();
    invoke<Detail>("inspectProject", { projectId }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setDetail(data);
          setDraft(data.agents.content);
          setDetailError("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) setDetailError(message(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setInspecting(false);
      });
    return () => controller.abort();
  }, [projectId, version]);

  async function registered(path: string) {
    const rows = await invoke<Project[]>("listProjects");
    setProjects(rows);
    setListError("");
    const key = (value: string) =>
      /^[a-z]:[\\/]|^\\\\/i.test(value) ? value.toLowerCase() : value;
    const row = rows.find((item) => key(item.path) === key(path));
    if (!row) throw new Error("已登记，项目列表发生变化，请刷新。");
    return row.id;
  }
  return {
    projects,
    projectId,
    selected,
    select,
    registered,
    loading,
    inspecting,
    detail,
    detailError,
    draft,
    setDraft,
    version,
    setVersion,
    setDetailError,
    listError: listError || (target && !loading && !selected ? "项目已取消登记，请重新选择。" : ""),
  };
}
