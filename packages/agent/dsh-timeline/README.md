# @morlay/dsh-timeline

上游实验包 `@deepseek-ai/dsh-timeline`（任务树 / 进度条 / 定时报告）的两条装配行。

## 用法

```ts
// 宿主半
import { provideTimeline } from "@morlay/dsh-timeline";
// 浏览器半
import { provideTimelineUi } from "@morlay/dsh-timeline/ui";
```

## 事实

- 这是**行**不是模块：两半各一个 `fromCordis(上游插件)` 的适配行，不发布服务（产出全是副作用：工具 / 命令 / 投影 / 报告 / 页签 / dock）。
- 宿主半 `TimelineDefault` 把上游 `inject` 的六个名字交进 `mount` 的 deps：`agents` / `sessions` / `sessionProjections` / `tools` / `llm` / `systemPrompt`（全部是同名契约令牌）。给 deps 是为了让内核排出依赖边、缺谁在装配期点名；只靠 store 就退化成「必须排在提供者之后」的隐式约定。
- 浏览器半 `TimelineUi` 同理交七个：`slots` / `locale` / `sidebarRightTabs` / `sidebarRight` / `configForms` / `connection` / `sessions`。
- 配置一律走上游 `Config` 的 schema 默认值（`fromCordis` 用 `Config({})` 规范化），本包**不加 `configure`**。
- 工具名固定为 `timeline_tree` / `timeline_tasks` / `timeline_pull` / `timeline_read` / `timeline_reply`；命令名 `timeline`；右栏页签 kind `timeline`。

## 已知副作用（不是 bug）

本部署**故意不提供插件市场**（`@deepseek-ai/dsh-client-ui-plugin-manager`），于是：

1. timeline 的**设置表单无处可去** —— 它注册进 slot `plugins.bundle.config`，而那个 slot 由插件市场页的 `main` 注册声明。其余界面（右栏页签 / 输入区 dock / 工具卡）都在。
2. 那份 config form 因此恒 `unavailable`，`autoOpenSidebar`（第一棵任务树出现时自动开右栏）**不会触发**；要它生效得让 Host 服务 `timeline-experimental` 这个 settings 命名空间，那不在本包。

## 构建（新建同类包时照这条）

`pnpm exec devkit build --filter @morlay/dsh-timeline` 要 `target/dts` 里已有本包的 `src/index.d.ts`：
**新包第一次构建前先跑 `just dts`**，否则报 `声明缺失: target/dts/packages/…/src/index.d.ts（先跑 target/dts 的全仓声明生成）`。
声明树是产物、不进 git（见[如何写的「包出口」一节](../../../.agents/standards/how-to-write.md)），
所以新建包或改了 `exports` 面之后的第一次构建，都要先让声明树认得这个入口。

## 上游状态

`@deepseek-ai/dsh-timeline` 在 `packages/experimental/`：发布不等于提升，**没有稳定性承诺**。
