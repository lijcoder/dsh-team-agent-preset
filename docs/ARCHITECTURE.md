# Team Preset 架构与开发指南

这是一个由配置和提示词组成的 DSH 预设。它不启动自己的服务，也不实现模型调用、任务调度器或数据库。排查问题先分清两件事：**宿主能否提供某个能力，预设要求模型怎样使用它。**

## 1. 从安装包到一次派工

```text
DSH 加载组合包
  package.json → presets/team.patch.yml → 注册 team 或 team-dev
                  ├─ persona：读取协调者模板，填入本包的协议路径
                  └─ 工具：协调者白名单 → 原版 PTC 注册器与宿主运行时

业务项目中的根会话
  用户 ⇄ Team（协调者） ⇄ 主 Worker（ptc） ⇄ 可选子 Worker（ptc）
             │                    └── 按派工消息读取 Worker 协议
             ├─ 共享任务板：任务归属、状态、依赖、成果入口
             ├─ 需求工作区：管理记忆和专业成果
             └─ Timeline：可选的整体进度视图
```

**装载。** [包清单](../package.json) 的 `dsh.bundle.patch` 指向[预设配置](../presets/team.patch.yml)。顶层 `preset-team` 是 Loader 的加载项 ID；`config.id: team` 是会话选择的预设 ID。`tool-registry-ptc` 这一行只挂载一个[PTC 工具白名单插件](../plugins/ptc-tool-allowlist.mjs)。

**工具白名单。** `config.allow` 是协调者工具名的唯一运行清单。插件复用宿主 `PtcToolRegistry` 和 `mountRoot()`，保留 `run_code` 入口与原版执行管线。`include` 接收实时工具来源，枚举和按名查询都取“该 Agent 可用 ∩ 名单允许”。可选服务缺席时不会报未知工具，也不会自动创建能力；后来新增的未授权工具不会进入 SDK。不改变宿主注册或 Node 权限。见 [D012](decisions/D012-ptc-allowlist.md)。

**独立工具说明。** [提示段屏蔽插件](../plugins/prompt-section-suppress.mjs)仅依赖系统提示服务和预设作用域，不依赖 PTC。在 `config.sections` 逐项填写完整的 `tool:` 段名；Team 仅覆盖终端、终端面板和会话查询三段。配置与工具白名单分开维护：一个控制教程，另一个控制绑定。不要按工具名前缀批量清空提示。见 [D013](decisions/D013-prompt-sections.md)。

**其他预设如何复用。** `ptc-tool-allowlist` 不依赖 Team 的角色、工具名或预设 ID。其他预设可以把同一模块作为自己的 PTC 根插件，分别传入 `config.allow`（例如 `[read, read_image]`）。每个实例只使用自己的名单；不要再挂第二个 PTC 根。模块当前随本包分发，并非单独的 npm 包。

**协议传递。** `persona.prefix` 在装载时按包名解析[协调者模板](../prompts/team.prompt.md)和 [Worker 协议](../prompts/worker.protocol.md)，将 `__WORKER_PROTOCOL_PATH__` 替换成 JSON 编码的绝对路径，而非协议全文。新成员是原版 `ptc`，不自动继承上级对话或这份协议。派工者要传版本、路径、任务标识与授权，成员先读取并核对。若读不到，先核对实际安装包、执行主机和读取权限。

**执行与回传。** Agent teamwork 提供共享任务板。没有任务板仍能讨论，但按预设约定不能正式派工。Team 核定输入版本、主单必需项与验收条件；主 Worker 按任务需要和宿主深度限制决定是否再分工。子 Worker 不再委派，向主 Worker 回传；主 Worker 收齐并验证后交给 Team。启动回执、任务状态和验收证据不能互相替代。见 [D005](decisions/D005-dependencies.md) 和 [D006](decisions/D006-delegation.md)。

**恢复。** 主单保存工作区、管理记忆（MEMORY）和协议入口。Team 用 MEMORY 记录当前目标、禁令、暂停项和有效成果；恢复时对照用户最新指令与依赖版本。业务项目自己的 `AGENTS.md` 和 Skills 决定具体流程，本仓库的维护指南不会随预设安装。

## 2. 改动应该落在哪里

| 要改的行为 | 先看哪里 | 同步核对 |
| --- | --- | --- |
| 何时调查、派工、暂停或验收 | [协调者模板](../prompts/team.prompt.md) | [预设回归](../test/team.test.mjs)中的约束和场景 |
| 成员接单、收齐子结果、提交前复核 | [成员协议](../prompts/worker.protocol.md) | 两端协议版本、派工消息与根会话验收条件 |
| 工具缺失、角色装载、预设 ID | [预设配置](../presets/team.patch.yml)、[过滤插件](../plugins/ptc-tool-allowlist.mjs) | 仅修改配置中的 `allow` 来调整名单，同步[清单断言](../test/team.test.mjs)，用[作用域回归](../test/allowlist.test.mjs)核对动态开关及成员隔离 |
| 新增运行文件或改包名 | [包清单](../package.json)、[打包工具](../scripts/pack.mjs) | 运行摘要、包内自引用和[双包测试](../test/pack.test.mjs) |
| 文档规则和提交门禁 | [检查工具](../scripts/check-docs.mjs)、[提交钩子](../.githooks/pre-commit) | [工具回归](../test/check-docs.test.mjs)用临时仓库验证部分暂存和拦截行为 |

例如，“主 Worker 提前交单”先查成员是否拿到正确协议，再查子结果是否回到直属上级，最后核对 Team 的放行条件。若问题是装错包，改提示词不会解决。

## 3. 本地开发和验证

使用原版 `ptc` 在源码仓库维护。已验证环境见[当前状态](STATUS.md)。PTC 和配置解析依赖由 DSH 提供，不在工作区另装副本。文档检查只需 Node.js，提交钩子还需要 Git。完整回归需要 npm、tar、支持 `git hook run` 的 Git、对应本地标签，以及能加载宿主模块的 DSH CLI 包目录。

**版本约定。** 本项目的包版本和 Git 标签都用一个 `v` 前缀，例如 `v0.0.1-alpha.9`。开发快照沿用该前缀；读取旧标签或归档时兼容不带 `v` 的清单，保留原始内容和校验值。DSH 依赖按最近发布的 RC 及其实际配套包选取：当前使用 PTC `^0.4.0-rc.2` 和 Schemastery `~3.21.0`。兼容范围不改变本机运行的宿主版本。

```sh
# 新检出在仓库根执行一次；只设置当前仓库，不覆盖其他钩子
npm run hooks:install

# 编写时检查工作区；提交前可手动重现钩子的检查范围
npm run check:docs
npm run check:docs -- --staged

# 在启动 DSH 的环境外，先把路径改成实际 CLI 包目录（含 package.json）
export DSH_INSTALL_DIR="/absolute/path/to/deepseek-harness/apps/cli"
npm run check       # 工作区文档检查通过后再执行 npm test
npm run test:pack   # 只排查打包时可单独运行
```

`scripts/` 提供工程能力，`test/` 验证实现，`.githooks/` 负责触发。[指令加载测试](../test/instructions.test.mjs)检查维护指令的发现范围；[打包测试](../test/pack.test.mjs)检查包内容和随包首页。它们都不在提交时执行。离线通过不代表模型行为符合预期，真实评测按[评测说明](../evals/README.md)另行确认。

### 提交被拒绝时

默认检查根目录的首页、维护入口和变更日志，以及 `docs/`、`evals/` 下的 Markdown。钩子只读 Git 本次准备提交的完整快照，包括未改的文档和被链接的文件，不自动修改或暂存。若普通检查通过而暂存检查失败，用 `git diff --cached` 对照，修复后将相应改动和链接目标一起暂存。

| 对象 | 硬上限 |
| --- | --- |
| [维护入口](../AGENTS.md) / [当前状态](STATUS.md) | 分别为 1,200 / 1,500 汉字 |
| [项目首页](../README.md)、[目标与愿景](VISION.md)、本指南 | 各 2,500 汉字 |
| [决策目录](decisions/README.md)内每篇（含索引） | 1,000 汉字；每份索引最多 30 条决策 |
| [变更日志](../CHANGELOG.md) | 最多 10 个版本标题 |

按全文的汉字数计，等于上限可通过。超限先精简、拆专题或归档，不要删掉仍有效的约束。门禁不检查业务项目中的 MEMORY，不会改写提示词。详见 [D010](decisions/D010-doc-gate.md)。

## 4. 从改动到试用

1. 修改源码和相应回归，运行 `npm run check`。用 `npm run pack:dev` 冻结工作区；这一步不要求提交，也不会额外运行提交钩子。
2. 从 `dist/dev/` 取安装包，按[使用指南](../README.md)在获准的环境中更新 `team-dev`，新建会话，记下快照版本。开发包切换包名、加载项 ID、预设 ID 和显示名，并改写模板、协议及内部插件的包自引用，避免误读固定包。
3. 准备固定版本时，用 `npm run pack:release -- v0.0.1-alpha.9` 这样的命令读取已有标签，输出在 `dist/release/`。两种命令都不自动安装或发布；复用与回退见 [D009](decisions/D009-packaging.md)。

**插件卡片。** 包根的[英文入口](../locale/en.json)和[中文资源](../locale/zh.json)提供 `meta.title`、`meta.description`。开发包自动给标题加开发版后缀，不在源文案里重复添加。仅组合包有展示信息；会话选择器仍读预设配置。文案参与快照复用判断，不计入运行摘要。已有标签只打包当时的文件。

## 5. 核实版本与定位差异

从仓库根运行以下只读命令，不需要全局 `dsh`：

```sh
npm run doctor                                     # 环境、门禁、源码、归档、安装证据
npm run session:version -- /path/to/session.zip    # 导出日志中协调者指纹的变化点
npm run diff:runtime                               # 最近生成的开发快照 → 当前工作区
npm run diff:runtime -- release dev --stat          # 最近固定包 → 最近开发快照，只看摘要
npm run diff:runtime -- v0.0.1-alpha.6 worktree     # 指定本地标签 → 包括未暂存修改的工作区
npm run diff:runtime -- h709d2189e881 release --exit-code
```

**先看来源。** [诊断工具](../scripts/doctor.mjs)检查 CLI 包目录 `DSH_INSTALL_DIR` 和 profile 目录 `DSH_PROFILE_DIR`，缺少路径时不推断当前会话。清单选用不等于插件已激活。若 `team` 链接到本工作区，即使版本号与固定包相同，也不是固定安装。先核对[安装步骤](../README.md)，再开新会话确认。没有快照或未提供宿主路径不算故障；归档损坏、配置路径无效等错误返回 1。

**再选两端。** [差异工具](../scripts/diff-runtime.mjs)接受 `worktree`（或 `.`）、本地版本标签、两条 `.tgz` 路径、`dev`、`release`，也可填开发包名中 `h` 后的 8–12 位构建摘要（可带 `h`）。单参数默认与工作区比较。通道按首次构建时间取最近的归档，复用旧包不更新时间；要复现实验请指明路径或摘要。

默认输出各部分变化和逐行差异；加 `--exit-code` 时相同返回 0、有差异返回 1，输入或核验失败返回 2。通道查询校验同目录构建记录；单独指定无记录的包时会提示无法验证完整性。检查旧包不会回写记录。

**看对摘要。** `contentHash` 定位构建，`runtimeHash` 用于跨版本比较，`integrity` 核对归档字节。版本号、通道身份及[指纹首行](decisions/D014-session-fingerprint.md)不计运行差异。配置与指令正文逐字比较，不推断行为。见 [D011](decisions/D011-runtime-checks.md) 和[工具回归](../test/runtime.test.mjs)。

[维护指南](../AGENTS.md) · [当前状态](STATUS.md) · [设计取舍](decisions/README.md)
