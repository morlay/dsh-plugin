# 右栏某个 tab 没出现，怎么排查

状态：排查入口（不是债）。
范围：右栏 tab 的**注册与正文配对**（框架层 `sidebarRightTabs` / `slots` 的语义）+ 一条域侧前置事实（`RightbarSeats` 的 children 声明）。业务侧怎么往这个座位注册由各包自己的设计写，这里只收「没出现」的分岔。

症状只有三种，按顺序看一眼就能分岔：

| 现象                                        | 原因                                                                                             | 查什么                                                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 标签条里**没有**那个 chip                   | `sidebarRightTabs.register(definition)` 没跑（该行 `onInit` 没执行到，或被同批前一条的抛错中断） | 控制台：上游注册表抛的是 `sidebarRight: tab type id "…" is already registered` / `tab kind "…" is already registered`；本仓 `tabs.service.ts` 抛 `sidebarRightTabs 未初始化：装配顺序错误`。再确认该行 `onInit` 执行到 |
| 有 chip，点开是「这个标签的正文还没有注册」 | 正文注册的 **key 与 `definition` 的 id 不匹配**                                                  | 正文那条 `slots.register({ name: 'sidebar.right.pane.tab', key })` 的 `key` 必须是类型的 id（不是 kind）                                                                                                               |
| 都在，但视觉是裸的                          | 样式没进产物                                                                                     | `*.module.css` 由构建期内联成「注入 `<style>` 的 JS 模块」（`packages/zephyr/zephyr-dev/src/cordis-assets/styles.ts`）；查 `just custom build` 的 `client_modules` 里该包的 CSS 入口                                   |

两条前置事实（已验证，别重复怀疑）：

- **顺序不是问题**：`slots.inject` 会订阅声明变化、就绪即装（判据 `packages/zephyr/zephyr-app/src/client/renderer/__tests__/slots-late-declaration.spec.dom.ts`）；
- **声明方是 `RightbarSeats` 的 children**（`packages/agent/dsh-conversation/src/ui/shell/rightbar-seats.ts`）：`sidebar.right.pane.tab` / `.title` 由 `rightbar.session` 的注册声明，上游行（terminal / browser / files / preview）都往这两个名字注册。

探针（真跑时，选择器取自上游右栏组件）：

```js
document.querySelector("[data-sidebar-right-session]")?.innerHTML.slice(0, 1200);
```
