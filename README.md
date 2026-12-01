# Zephyr

DeepSeek Harness（DSH）的插件工作区。上游 `@deepseek-ai/*` 在 `vendor/` 里只读；我们只用 cordis 插件层扩展它
（plugin / settings namespace / 本地 patch），不改上游源码。

## 三条命令

```sh
just test     # 全量测试
just build    # 全量构建
just audit    # 结构性判据（依赖方向 / 契约守卫 / 文档引用 / 部署值读点）
```

其它入口见 [`justfile`](justfile)（`just --list`）。本地起应用：`just dev`；打整装产物：`just custom build`。

## 层与包

依赖只能向下，反向 import 即错（[系统设计](.agents/designs/20260917-系统设计.md#二分层与依赖)）。

| 层     | 目录                       | 它是什么                                                           |
| ------ | -------------------------- | ------------------------------------------------------------------ |
| 框架   | `packages/zephyr/`         | cordis 的强类型 DSL 与装配内核、宿主/浏览器框架、启动器            |
| 能力   | `packages/agent/`          | 每个域一个包（`contract` / `endpoint` / `server` / `ui` 四块职能） |
| 扩展   | `packages/agent-ex/`       | 换掉默认实现，或往既有装配面追加行                                 |
| bundle | `packages/dsh-bundle/`     | 把扩展反向翻译成 dsh 能装的插件声明                                |
| 桌面   | `packages/zephyr-desktop/` | Electron 壳与桌面命令树                                            |
| 装配   | `apps/`                    | 部署清单与部署值（`zephyr-custom` 从源码装，`dsh` 验发布线）       |
| 工具链 | `devpackages/`             | 不发布：devkit 的构建与审计、声明树、类型产物生成                  |
| 上游   | `vendor/deepseek-harness/` | 按 `mise.toml` 的版本锁定的只读源码副本                            |

`packages/**` 全部发布；`devpackages/**` 与 `apps/**` 不发布。各包的门面与用法看它自己的 `README.md`。

## 从哪读下去

- 改代码之前：[仓库根规则](AGENTS.md)（域与 owner、红线、事实写哪）—— 一份 `AGENTS.md` 就是一个域
- 想知道某个词什么意思：[定义权地图](.agents/GLOSSARY-MAP.md)
- 想知道为什么这样分层：[系统设计](.agents/designs/20260917-系统设计.md)
- 想跟上游演进：[上游同步](.agents/skills/zephyr-upstream-sync/SKILL.md)

发布只走 `just publish`（CI 发 GitHub Packages）或 `just publish-npm`（本地 / npmjs），见[交付与发布](.agents/standards/how-to-verify.md#交付与发布)。
