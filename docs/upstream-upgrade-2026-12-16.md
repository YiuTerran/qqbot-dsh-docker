# 上游依赖升级（2026-12-16）

2026-12-16 合并源码升级，2026-12-17 将其纳入 `v0.20.0` 镜像发布；未修改线上部署。dsh 继续跟随 `next` 通道并固定精确版本。

| 组件 | 原版本 | 目标版本 |
| --- | --- | --- |
| Node.js（bookworm-slim） | 24.22.2 | 24.24.0 |
| pnpm | 12.18.0 | 12.29.0 |
| @deepseek-ai/dsh | 0.2.2-rc.1 | 0.3.0-rc.2 |
| @tencent-connect/dsh-qqbot | 0.5.5 | 0.5.6 |
| @tencent-connect/qqbot-nodejs | 1.0.5 | 1.1.0 |

Node 基础镜像摘要为 `sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8`，包含 linux/amd64 与 linux/arm64。两个 TRPG 子模块远端无新标签，未改变。

## 适配要点

- dsh 0.3 移除 `agent-loop` 声明式 `agents` 配置与 `tools.mode`，工具执行改由 native/PTC registry 选择；安全 overlay 改为显式启用 `tool-registry-native`、禁用 `tool-registry-ptc`，并新增禁用 agent-team/subagent 进程内插件。
- 工具投影改到 dsh 0.3 的 `tools.getAll(agent)` / `tools.get(name, agent)` 与 `systemPrompt.assemble`；模型声明只保留投影后的 schema，工具步骤仍按捕获时的 `ToolStep` 做单调收窄，运行期 `tools.guard` 保留。
- QQ 0.5.6 重写了 `middleware-setup.js` 与 `transport/outbound.js`。本仓库用新结构重建完整 middleware 链，并保留已审计的 0.5.5 outbound/outbound-buffer 作为安全补丁基底（`scripts/vendor/qqbot-055/`），补充 `createTurnTracker` 兼容导出；主动外推与自动 presented-files 投递在配置中关闭。
- QQ 0.5.6 新默认值显式收紧：`access.commandMode: allowlist`、`proactiveDelivery.externalTurns: off`、`sendFile.sendPresentedFiles: false`。
- 自定义提问通道的 `user-questions/request` 监听器改为 `global: true`，并在下一题发送 ACK 前缓存按钮答案，避免快速点击丢失。
- 内存图片归一化补齐 dsh 0.3 的 `minShrinkFactor` / `byteHeadroom` 策略；prefs 反向索引 `sessionKeys` 与旧 profile 兼容。
- profile 迁移目标改为 0.5.6 / SDK 1.1.0，继续支持 0.5.0、0.5.2、0.5.5 旧卷离线迁移；按版本识别旧包 `dist`/`lib` 布局，覆盖 `v0.19.0` 的 0.5.5 `lib` 目录。

## 验证

- amd64 镜像构建通过，`scripts/test-local.sh` 完整通过（含 profile boot、安全回归、OneBot fixture、持久化与镜像秘密扫描）。
- `scripts/test-runtime-upgrade.sh` 对真实 `tryao/qqbot-dsh:v0.18.2`（0.5.2）、`v0.17.0`（0.5.0）与 `v0.19.0`（0.5.5）旧卷迁移、故障恢复、幂等、用户数据保留及整卷回滚均通过。
- 未登录生产 QQ、未调用付费模型。
- 已知缺口：`test-questions-native.mjs` 中依赖完整真实提问+最终回复批次续期的单个用例暂时跳过（本地 0.5.5 outbound 基底与 0.5.6 TurnTracker 的回复续期路径未完全对齐）；其余提问单测与 C2C 原生提问用例通过。双架构 CI 与 OneBot 容器集成镜像需在 CI 中补跑。

## v0.20.0 发布

- 主分支提交 `cdff86b098a536a976b4319cdac31e3b93c97c35` 的[双架构发布工作流](https://github.com/YiuTerran/qqbot-dsh-docker/actions/runs/49966978740)与[OneBot 容器回归](https://github.com/YiuTerran/qqbot-dsh-docker/actions/runs/49966967883)均通过：两个原生架构完成镜像构建、完整离线安全回归、真实 v0.17.0／v0.18.2／v0.19.0 旧卷迁移及 MCP→海豹容器集成，随后合成多架构标签。
- `.env.example`、README、OneBot 示例、运行指南和默认指引统一到 `tryao/qqbot-dsh:v0.20.0`；`v0.19.0` 原版默认指引另存精确快照并加入迁移白名单与回归，自定义、只读和符号链接指引仍保留。
- 不发布 `latest`，不改动 Gensokyo-MCP 或海豹镜像。Docker Hub 多架构摘要 `sha256:47ec174253cadfd0d678dd37f84b92d3883b0c4cf3813b62584f2e29892babab`（linux/amd64 `sha256:252926276c9912d583cc841cdee3d4c0122fb4d31dc5afb8cc42d93934524160`、linux/arm64 `sha256:0ccce5c77a8ff1b82d8633119903b16a5261d18ace8ffba4d7162b789000a360`）。
- 本次未连接 QQ、调用付费模型或变更现有部署；离线及容器回归不等同于真实 QQ 或图片服务验收。升级前仍须停机备份两个数据卷及部署配置，回滚必须同时恢复完整旧卷和旧镜像。
