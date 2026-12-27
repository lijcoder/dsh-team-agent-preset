# dsh-team-agent-preset

DSH Agent Team 的 agent preset 配置仓库（bundle）。当前只包含 `leader` 角色；后续角色（analyst / developer / reviewer / tester）按同一结构新增。

## 目录结构

```
dsh-team-agent-preset/
  package.json                 # bundle 清单，version 即发布版本
  presets/
    leader.patch.yml           # leader 角色声明（人设通过 !!js 引用 prompts/leader.md）
  prompts/
    leader.md                  # leader 的人设/提示词（可独立编辑）
  CHANGELOG.md                 # 变更记录
  README.md
```

后续可选目录（需要时再建）：`skills/`（角色专属 skill 文件）。

## 版本与升级约定

- 只修改 Git 管理的源文件，不直接改 `~/.dsh/profiles/.../node_modules` 里的安装副本；不在 profile 的 `cordis.patch.yml` 里再覆盖同一 preset 行。
- 每次变更递增 `package.json` 的 `version` 并更新 `CHANGELOG.md`。
- preset `id` 是契约（会话日志记录它、leader 的 `allowedAgentPresets` 引用它），不要重命名或删除；要换角色新增 id。
- 升级步骤：改源文件 → 递增 version → 重新安装 bundle（`plugin_manager install_bundle`，target 为本目录）→ 查看 `list_bundles` / `list_plugins` → 新开会话验证（旧会话保留旧 revision）。
- 回滚：`git checkout <上一个 tag>` 后重新安装，再开新会话。
- 工具白名单、`allowedAgentPresets`、`tool-fs` 开关属于安全边界，变更要单独 review。
- 角色间有关联，放在同一个 bundle 里一起升级。

## leader preset 内容

- **人设**：唯一用户接口；只做需求澄清、任务拆分、派活、汇总与汇报；不编码、不评审、不改文件。
- **只读工具**：`tool-fs`（`write`/`edit`/`applyPatch` 全关）、`tool-fs-search`；**没有 bash**。
- **派活后不阻塞**：leader 派发子 agent 后直接结束本轮并可接收新消息，子 agent 完成后由完成通知唤醒。
- **工具白名单**：preset 内挂载 `tool-registry-native`，`allow` 仅包含读（`read`/`glob`/`grep`）、提问（`ask_user_question`）、子 agent 调度（`subagent`/`list_agents`/`send_message`（刻意不放行 `wait_agent`，防止 leader 阻塞等待子 agent；子 agent 完成后会由完成通知自动唤醒 leader））、共享任务板（`team_task_*`）和时间线（`timeline_*`）；宿主注入的 `cua_run_code`、`terminal_*` 及其他未列工具会被过滤（与内置 chat preset 相同机制）。
- **提问**：`ask_user_question`，用于需求澄清和两个门禁（方案确认、验收）。
- **子 agent 调度**：`subagent`（`provider: spawn`，`agentPreset: standard`，`allowedAgentPresets: [standard]`）、`list_agents` / `send_message` / `wait_agent`。
- **没有挂载任何 skill**：不含 `skill-filesystem` 和 `tool-skill`。
- **工作规则**：两个人工门禁、任务板 DAG 调度、8 个并行子 agent 的波次派活、写范围错开、上下文包与交付快照、验收问题通道（BUG-n / FIX-n）、失败重试上限、汇报格式。
- 提示词存放在 `prompts/leader.md`，`presets/leader.patch.yml` 里通过 `!!js` 在加载时读取：**只从已安装包中解析**（`createRequire(baseUrl).resolve('@lijcoder/dsh-team-agent-preset/package.json')` 所在包的 `prompts/leader.md`），不读取源码目录；因此发布/安装时 `prompts/leader.md` 必须随包一起分发。如果更改包名，需同步修改表达式中的包名。
- 保留 `agent-instructions`：把工作区 `AGENTS.md` / `CLAUDE.md` 注入上下文（不是 skill）。
- `team_task_*` 工具由 Team 模式运行时自动挂载，不写进 preset；新会话需开启 Agent teamwork。

## 子 agent

只允许内置的 `standard` preset（拥有完整读写、搜索与 bash 工具），不传 `agent_preset` 时也默认用 `standard`。派活时在简报中写明它本次担任的角色（分析、开发、审查、测试）、边界和交付格式。

注意：目前审查与测试也用 `standard`，不是机制上的只读/受限工具，只靠简报约束。后续可新增专用角色 preset 并用 `allowedAgentPresets` 切换。

## 安装

让 DSH 里的 agent 安装（推荐）：

```
plugin_manager install_bundle，target = /Users/lijie/work/ai/dsh-team-agent-preset
```

安装会改动 DSH profile 并加载插件代码，需要 Full access 或授权。

或使用 CLI（如果当前环境可用）：

```bash
dsh plugin --profile web add file:/Users/lijie/work/ai/dsh-team-agent-preset
```

安装后在 Plugins 页或 `list_plugins` 里能看到 `preset-leader` 行；需要新开会话，preset 改动才会作用于新 agent。

## 验证

1. 新会话选择 `Leader`，打开 Agent teamwork。
2. 检查该会话的请求工具列表：应出现 `subagent`、`team_task_create` 等，且没有 `bash`、`write`、`edit`、`apply_patch`，也没有 `skill`。
3. 对 leader 说一个需求，观察它是否先派 `standard` 子 agent 分析、在方案确认处停下来问你，并用任务板记录任务。
