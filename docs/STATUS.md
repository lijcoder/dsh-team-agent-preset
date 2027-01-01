# 接手快照｜Team Preset

**当前没有正式评测用例，也没有真实模型评测结果。** 只有一个[教学 Demo](../evals/cases/demo.md)，用于理解评测方法。讨论中举过的例子不能直接转成用例或待办。

## 已知状态

- **当前基线**：`v0.0.1-alpha.9`，Worker 协议 `v1`。[第九版](../CHANGELOG.md)为协调者加入[会话指纹](decisions/D014-session-fingerprint.md)。第八版固定包及更早版本不含指纹。
- **工具与提示**：[D012](decisions/D012-ptc-allowlist.md) 只向协调者提供[配置](../presets/team.patch.yml)里当前可用的工具；[D013](decisions/D013-prompt-sections.md) 仅在 Team 预设覆盖终端、终端面板、会话检索的三段说明。Worker 仍用原版 `ptc`。
- **本地打包**：[双通道](decisions/D009-packaging.md) 将模板、协议和两个插件分别解析到各自的包。用 `npm run pack:release -- v0.0.1-alpha.9` 获取本地固定包，用 `npm run pack:dev` 创建或复用快照。
- **文档门禁**：[工作区检查](../scripts/check-docs.mjs)与[提交钩子](../.githooks/pre-commit)共用规则，提交时只检查暂存快照。篇幅超限直接失败。本地已启用并验证，其他检出按[架构与开发指南](ARCHITECTURE.md)启用。
- **版本核对**：[诊断](../scripts/doctor.mjs)与[运行差异](../scripts/diff-runtime.mjs)只读。`npm run doctor` 查看环境、归档和磁盘安装来源；`npm run diff:runtime -- release dev` 对比两个通道最近生成的包。目录链接不是固定安装，磁盘状态不能证明会话实际生效。详见 [D011](decisions/D011-runtime-checks.md)。
- **离线验证**：2027-01-01，DSH `0.4.0-rc.2` 和 `0.4.1-alpha.1`，Node `24.21.0`、npm `11.19.0`、Git `2.55.0`。`npm run check` 检查 23 份文档；[作用域与白名单](../test/allowlist.test.mjs)、[预设](../test/team.test.mjs)、[打包](../test/pack.test.mjs)、[历史指纹](../test/session-version.test.mjs)、[指令加载](../test/instructions.test.mjs)、[文档工具](../test/check-docs.test.mjs)及[诊断与差异](../test/runtime.test.mjs)两套宿主各 57 项通过，未跳过。
- **指纹验证**：第九版运行摘要 `f61cd1ed22d1` 与第八版一致（排除指纹等元数据）。临时固定包与开发构建均经宿主内存会话回读；先行快照 `h6ee137d6da42` 的系统消息用 JSONL、ZIP 回读均匹配归档。
- **使用边界**：标签和本地归档不代表线上已切换。此前第八版加载问题未取得线上错误原文，本版未针对该现象修复；不据隔离回归推断在用实例正常。
- **交接入口**：新会话先读[目标与愿景](VISION.md)和本页，操作说明见[项目首页](../README.md)。离线验证不代表模型会遵守规则。

## 下一步

获准后按[使用说明](../README.md)安装第九版固定包，新建 `team` 根会话。用 `/export` 下载日志后，在维护仓库运行 `npm run session:version -- <导出包>` 核对版本、事件序号和归档；无标记时不按日期或当前版本倒推。

等用户提供并确认真实需求或复现问题后，再确定评测输入、验收标准、环境和预算。不默认启动真实评测、安装预设或修改宿主设置。

## 已知风险，不等于已发现线上缺陷

- [工具绑定](decisions/D012-ptc-allowlist.md) 与[独立提示段](decisions/D013-prompt-sections.md) 分开控制，不封锁 Node API。升级宿主或开放新能力时核对段名和说明是否适用。
- [任务板](decisions/D005-dependencies.md) 不锁定写入，也不会自动判断输入是否失效。
- [两级回传](decisions/D006-delegation.md) 不能只等通知；[立即停止](decisions/D007-control.md) 不会自动中断后代。
- [恢复入口](decisions/D004-memory.md) 依赖实际记录；没有记忆入口就不能宣称压缩后可恢复。

## 更新本页

只保留当前版本、证据、优先问题、下一步与待决项。出现问题先记现象、预期、版本和影响；确有对应的正式用例时再关联。历史依据留在决策和变更记录中，不追加聊天流水。

[目标与愿景](VISION.md) · [维护指南](../AGENTS.md) · [设计决策](decisions/README.md)
