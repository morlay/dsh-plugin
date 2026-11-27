// 本包占的位置：右栏面板那一页（keyed 座位）。
//
// **位置由声明方拥有**：`sidebar.right.pane.tab` 已由右栏的 tab 机制声明（`@SlotProvider` 只能声明一次，
// 再声明一次就是「service 已被注册」——真实现场：页面装配直接失败）。本包只是贡献一个 key 的视图，
// 所以走运行时的 `Slots.register`（位置名只有运行时才知道，调用点用 `as never` 收窄），不碰声明。
/**
 * 右栏面板那一页的 id / kind / key：**接管上游浏览器页的 `browser`**。
 *
 * 为什么不写包名（本仓其它扩展的做法）：用户要的是「和上游一样」，而"一样"的具体内容是
 * 同一条 kind/key 带来的**继承**——⌘T 命令、guide 文案、8 种 locale 都挂在这个 key 上；
 * 换个 key 就得自己补一份，然后永远在跟。上游 `ui-sidebar-browser` 不在本仓的装配链里
 * （`dsh-conversation/src/ui/shell/index.ts` 明说不装：两个入口并存时用户没法选），所以不撞。
 */
export const PANEL_ID = "browser";
