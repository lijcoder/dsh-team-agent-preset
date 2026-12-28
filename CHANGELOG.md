# Changelog

## v0.0.1-alpha.1

- 新增 `leader` preset（`presets/leader.patch.yml`）：纯路由型团队负责人，唯一用户接口，不写代码、不评审、不改文件。
- 工具：只读 `tool-fs`（write/edit/applyPatch 关闭）、`tool-fs-search`、`ask_user_question`、`tool-subagent-control`、`tool-subagent`；无 bash，无 skill。
- 子 agent：默认 `agentPreset: standard`，`allowedAgentPresets: [standard]`（不使用 chat）。
- 人设规则：需求澄清、两个人工门禁（方案确认 / 验收）、共享任务板 DAG 调度、8 个并行子 agent 波次派活、写范围错开、上下文包与交付快照、验收问题通道（BUG-n / FIX-n）、失败重试上限与汇报格式。
- 人设提示词独立为 `prompts/leader.md`，由 `presets/leader.patch.yml` 通过 `!!js` 只从已安装包中读取（不读取源码目录，便于对外分发）。
- 修复 `tool-fs-search` 缺少必填配置 `sampleOverCapGlobResults` 导致 preset 加载失败的问题。
- 新增 `tool-registry-native` 白名单，只暴露读、提问、子 agent 调度、共享任务板和时间线工具，过滤宿主注入的 cua、terminal 及其他未列工具。
- 禁止 leader 用 `wait_agent` 阻塞等待子 agent：从工具白名单移除 `wait_agent`，并在提示词中要求派活后直接结束本轮，由子 agent 完成通知自动唤醒。
- leader 改为纯路由：不再挂 `tool-fs`/`tool-fs-search`，白名单移除 `read`/`glob`/`grep`，所有文件读写和调研交给子 agent。
- 保留 `agent-instructions` 注入工作区 AGENTS.md/CLAUDE.md（非 skill）。
