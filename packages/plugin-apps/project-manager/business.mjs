import { businessTools } from "@moon/plugin-app-kit/business-tools.mjs"
import { projectManagerOperations } from "./contract.mjs"

export const business = businessTools({
  id: "project-manager",
  label: "项目管理",
  operations: projectManagerOperations,
  guide: {
    read: "先 list_projects 或 agents_status，再 inspect_project / read_agents_project。结果未知查 get_receipt 或 agents_sync_result。",
    run: "按 expectedRevision 预览单项目修改，或按 agents_status 版本预览批量 AGENTS.md 同步，核对差异后再应用。",
  },
  groups: {
    read: [
      "read",
      "项目配置、AGENTS.md 资产库与同步状态和变更回执",
      {
        inspect_project: "inspectProject",
        list_library: "listLibrary",
        agents_status: "agentsStatus",
        read_agents_project: "readAgentsProject",
        preview_agents_detail: "previewAgentsDetail",
        agents_sync_result: "agentsSyncResult",
        recent_agents_publication: "recentAgentsPublication",
        get_receipt: "getReceipt",
      },
    ],
    registry: [
      "write",
      "登记、取消登记项目目录与更新工作区元数据",
      {
        add_directory: "addDirectory",
        unregister: "unregister",
        update_metadata: "updateProjectMetadata",
      },
    ],
    agents: [
      "write",
      "维护 AGENTS.md 片段库、模板库与批量同步",
      {
        save_snippets: "saveSnippets",
        save_templates: "saveTemplates",
        preview_agents_sync: "previewAgentsSync",
        resolve_agents_preview: "resolveAgentsPreview",
        apply_agents_sync: "applyAgentsSync",
      },
    ],
    preview: [
      "write",
      "生成项目变更预览",
      {
        preview_change: "previewChange",
      },
    ],
    apply: [
      "write",
      "应用已预览的 Skill、MCP 或 AGENTS.md 修改",
      {
        apply_change: "applyChange",
      },
    ],
    services: [
      "read",
      "查询服务定义名称和继承来源",
      {
        list_definitions: "listDefinitions",
        list_moon_mcps: {
          target: "listMoonMcps",
          description: "列出 Moon 服务名称、说明和传输类型，隐藏连接参数。",
          project: ({ value }) =>
            value.map(({ name, transport, description }) => ({
              name,
              transport,
              description,
            })),
        },
        definition_info: {
          target: "readDefinition",
          description:
            "查看服务修订号与环境变量、请求头引用名称。连接参数由本机管理。",
          project: ({ value }) => ({
            name: value.name,
            revision: value.revision,
            environment: Object.keys(value.envRefs ?? {}),
            headers: Object.keys(value.headerRefs ?? {}),
          }),
        },
        trust_status: {
          target: "projectTrust",
          description: "只读查询已登记项目的信任状态。",
          input: {
            ...projectManagerOperations.projectTrust.input,
            properties: {
              projectId:
                projectManagerOperations.projectTrust.input.properties.projectId,
            },
            required: ["projectId"],
          },
        },
        inherited_mcp: "inheritedMcp",
      },
    ],
    definitions: [
      "write",
      "登记或导入 MCP 定义",
      {
        save_definition: "saveDefinition",
        import_mcp: "importMcp",
      },
    ],
    verify: [
      "write",
      "验证可信项目服务，可能启动本机进程",
      {
        verify_mcp: "verifyMcp",
      },
    ],
  },
})
