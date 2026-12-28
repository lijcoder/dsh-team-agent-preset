# Changelog

## v0.0.1-alpha.1

- 新增 `leader` preset（`presets/leader.patch.yml`）：纯路由型团队负责人，唯一用户接口，不写代码、不评审、不改文件。
- 子 agent：默认 `agentPreset: standard`，`allowedAgentPresets: [standard]`（不使用 chat）。
- 工具：纯路由，不挂读/写/搜索/bash/skill 工具；仅通过 `tool-registry-native` 白名单开放 `ask_user_question`、`subagent`/`list_agents`/`send_message`、`team_task_*`、`timeline_*`；过滤 `cua_run_code`、`terminal_*` 和其他未列工具；不放行 `wait_agent`，避免阻塞。
- 派活后不阻塞：提示词要求派发子 agent 后直接结束本轮，由完成通知自动唤醒，等待用户回答使用 `ask_user_question`。
- 人设规则：需求澄清、两个人工门禁（方案确认 / 验收）、共享任务板 DAG 调度、8 个并行子 agent 波次派活、写范围错开、上下文包与交付快照、验收问题通道（BUG-n / FIX-n）、失败重试上限与汇报格式。
- 人设提示词独立为 `prompts/leader.md`，由 `presets/leader.patch.yml` 通过 `!!js` 只从已安装包中读取（不读取源码目录，便于对外分发）。
- 保留 `agent-instructions` 注入工作区 AGENTS.md/CLAUDE.md（非 skill）。
