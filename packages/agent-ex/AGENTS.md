# packages/agent-ex —— 扩展层

> 判断一个东西属不属于这一层，只问一句：**它是「同一个令牌的第二个实现」，还是「往既有装配面追加的一行」？**
> 都不是 → 不属于这里：域语义归能力层（`packages/agent/`），装不装归装配层（`apps/`）。

本层只做两件事：用同一令牌换掉默认实现，或往既有槽位与工具注册表追加行。**契约、默认实现、装配顺序、装不装的开关都不归这里。**
**改动先在评审里说清「改哪个包 / 换掉谁 / 谁受影响」再动代码** —— 换错令牌不报错，只是装配面装了两份，或消费方拿到空壳。

## 三条红线

**① 不新增契约。** 只实现能力层已有的令牌，或往既有槽位追加行。要加方法 / 字段 / 服务名时先问：
**能力层有没有这个令牌？** 没有就不在这一层造。

**② 运行期零上游 import。** 上游基类与上游行一律经能力层的出口取（`@morlay/dsh-*/contract` 这类面）。
现状两处**具名例外**（判据 ② 与 ADR），只降不升。

**③ 装不装由装配层的清单决定。** 扩展里不写「我该不该被装」的开关（`enabled`、环境变量、工作区配置读点）；
装、剔、换哪个实现只出现在 `apps/**` 的清单里，且替换与剔除成对。

## 判据（可执行的那部分）

**① 入口纪律 + 扩展之间零依赖**（只许 `contract` / `testing` / `endpoint`，浏览器半多一个 `ui`）：

```sh
just audit     # 看「扩展边界」这一项，必须 ✓
```

**② 上游 import 只降不升**（当前基线 2 处**具名例外**，理由与销账条件见
[ADR](./session-rdb/.agents/adrs/20261127-上游import的两处具名例外.md)）：

```sh
pnpm exec vitest run packages/agent-ex/session-rdb/src/__tests__/boundaries.spec.ts
# 命中的必须恰好这两行，出现第三处即红线：
#   ① session-rdb/src/ui/session-editor/session-editor.store.ts   草稿交接沿用上游草稿位
#   ② session-rdb/src/ui/session-editor/user-message-actions.tsx  复用上游动作行的 extraActions 口
# 旧的 rg 口径 -g '*.ts' 漏掉 .tsx（第 ② 处就是这么漏的）；这条用例同时覆盖 *.ts 与 *.tsx。
```

**③ 不认识上层**（装配层与 bundle 层依赖本层，反向即错）：

```sh
rg -n 'from "@morlay/(dsh-bundle|better-session|dsh-session-mode-profile|dsh-configurable-sandbox-profile|dsh-agent-use-profile)' packages/agent-ex -g '*.{ts,tsx}'
# 必须零命中
```

**④ 替换与剔除成对**（同一令牌注册两次直接抛，或消费方拿到空壳）：

```sh
rg -n 'without\(' apps/zephyr-custom/src -g '*.ts'
# 逐行核：每个 without(X) 都能说出替的是哪个扩展；每个替换实现也能指出它的 without。
```

**⑤ 层回归**：`pnpm exec vitest run packages/agent-ex` + `just lint`。

## 记录

本层记录在 [`./.agents/`](./.agents/)；边界原文是 [`designs/20261113-扩展层.md`](./.agents/designs/20261113-扩展层.md)
（四个扩展各拥有 / 不拥有什么、依赖箭头朝哪边）。包级记录：[`session-rdb/.agents/`](./session-rdb/.agents/)
（`GLOSSARY.md` 定义编辑语义）· [`session-mode/.agents/`](./session-mode/.agents/) ·
[`configurable-sandbox/.agents/`](./configurable-sandbox/.agents/)；`agent-use` 只有实现，不立记录树。
记录格式与 home 规则见[仓库根规则](../../AGENTS.md)，这里不重复。
