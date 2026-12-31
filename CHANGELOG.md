# Changelog

## v0.0.1-alpha.7

- Team 协调者改为在运行时按配置过滤 PTC 工具。只向 `run_code` 提供 20 项白名单中当前可用的绑定，清单外的新工具默认不可用。
- 提供可复用的 `ptc-tool-allowlist` 插件。不同预设各自配置名单，Worker 继续使用原版 `ptc` 和协议 v1。
- 只对 Team 协调者屏蔽 `tool:pty`、`tool:pty-panel`、`tool:session-query` 三段不适用的工具说明。其他说明、任务板和原版 Worker 不受影响。
- 打包、诊断和版本对比同时识别白名单与提示段插件，兼容第六版及此前的开发快照。

## v0.0.1-alpha.6

- Coordinator 改用宿主 PTC 运行时和 `run_code`，由提示词约束工具用途，不再使用原生注册器白名单。
- 围绕单个需求渐进拆分任务，在主任务中记录工作区和 MEMORY 入口，便于恢复进度、授权与暂停条件。
- 独立打包 Worker 协议 v1，明确两级委派、主动回传、提交前版本复核和跨任务验收。
- 增加协议加载、四仓调研缺项、输入换版、间接依赖和写入冲突的离线测试。

## v0.0.1-alpha.5

- 新建 Worker 只用内置智能体模式 `ptc`，不再提供 `standard` 选项或回退。保留 Coordinator 的原生工具白名单、模型选择和异步派工。
- 将任务板 ID 与可选的 Timeline 树和叶子关联，明确派工、改派、进度回传和交付前检查。
- 区分首次认领和换人续办，提交前复核上游及成果修订，补充上游重开、分页恢复和持久化未确认时的处理。
- 增加打包预设的派工限制测试，以及使用 DSH 任务板服务和 PTC 工具绑定的离线交接测试。

## v0.0.1-alpha.4

- Coordinator 只协调、核对和转交。需要归纳、比较或交叉验证时，按依赖另派 Standard Worker 综合，不默认读回全部报告。
- 派单分别约定工作深度、交付方式和受众。短结果直接回传，长内容走文件；单份报告无需清单，过程资料限制在独占临时目录。
- 普通任务先在任务板完成，再通过最终答复交接一次。简化登记消息，按团队目录解析成果路径，保留修订去重、失效与补登规则。

## v0.0.1-alpha.3

- 每个新根会话独立初始化团队目录和 `INDEX.md`，同一根会话内的成员共享；任务板或索引不可用时停止派工。
- Coordinator 不再开放 `glob`、`grep`，只按已知路径核对协作资料。明确派工后立即返回、异常升级和集中汇报的规则。
- 统一 Worker 的任务认领、输入核实、独立成果文件和简短交接约定；增加会话复盘场景与提示词回归检查。
- 按任务选择摘要、单文件或 `MANIFEST.md` 清单交接；Coordinator 按修订登记新增、更新、替换和失效，漏报时根据预期路径补查。

## v0.0.1-alpha.2

- 将 Leader 改为通用的“团队模式”，预设 ID 从 `leader` 改为 `team`，加载项 ID 从 `preset-leader` 改为 `preset-team`，不保留旧 ID 别名。
- Coordinator 按目标为 Standard 成员分配职责，委派深度遵循 DSH 全局设置，按任务风险安排验证。成员可直接与用户及彼此交流，关键决策同步给 Coordinator。
- 增加文件检索和读写能力，按需维护团队目录与 `INDEX.md`。目录位置和工作流程遵循用户及项目约定。
- Coordinator 支持进度简报、手动压缩上下文（`/compact`）、读取图片、交付文件，以及查询和选择宿主允许的成员模型。
- 支持中途追加、按依赖排队、安全暂停、指定成员中断和恢复交接；保留派单后立即返回的异步行为。
- 新增离线测试，覆盖安装包加载、通用索引约定、工具权限和异步派单。

## v0.0.1-alpha.1

- 新增 `leader` preset（`presets/leader.patch.yml`）：纯路由型团队负责人，唯一用户接口，不写代码、不评审、不改文件。
- 子 agent：默认 `agentPreset: standard`，`allowedAgentPresets: [standard]`（不使用 chat）。
- 工具：纯路由，不挂读/写/搜索/bash/skill 工具；仅通过 `tool-registry-native` 白名单开放 `ask_user_question`、`subagent`/`list_agents`/`send_message`、`team_task_*`、`timeline_*`；过滤 `cua_run_code`、`terminal_*` 和其他未列工具；不放行 `wait_agent`，避免阻塞。
- 派活后不阻塞：提示词要求派发子 agent 后直接结束本轮，由完成通知自动唤醒，等待用户回答使用 `ask_user_question`。
- 人设规则：需求澄清、两个人工门禁（方案确认 / 验收）、共享任务板 DAG 调度、8 个并行子 agent 波次派活、写范围错开、上下文包与交付快照、验收问题通道（BUG-n / FIX-n）、失败重试上限与汇报格式。
- 人设提示词独立为 `prompts/leader.md`，由 `presets/leader.patch.yml` 通过 `!!js` 只从已安装包中读取（不读取源码目录，便于对外分发）。
- 保留 `agent-instructions` 注入工作区 AGENTS.md/CLAUDE.md（非 skill）。
