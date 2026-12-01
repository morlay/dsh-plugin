# packages/zephyr —— 框架层

> 判断一个东西属不属于这一层，只问一句：**它认识任何域吗？**
> 不认识 → 这里。认识 → 上层（`agent` / `agent-ex` / `dsh-bundle` / 装配层 / 桌面）。

本层只放「谁都能用、且不认识任何域」的机制；上层只能经本层的出口与契约使用它，**反向依赖即错**。

## 先做这一步：改动点先确认

**本层的任何代码改动，都要先把「改动点」讲清楚，拿到 owner 确认后再动代码。**

```
改哪个包    zephyr / zephyr-app / zephyr-ui / zephyr-dev / zephyr-cli / zephyr-rdb
改什么语义  哪个入口、哪个行为、为什么必须在这一层而不是上层
谁受影响    上层哪些包、哪些装配依赖它
```

理由不是流程洁癖：这一层是所有上层的地基，一处语义改动会在十几处装配里显形，而它的回归成本最高
（`packages/zephyr` + `packages/zephyr-desktop` 全量 + 桌面产物）。

## 四条红线

**① 不认识域。** 本层不 import 任何上层包：`@morlay/dsh-*` / `@morlay/session-*` /
`@morlay/agent-*` / `@morlay/better-session` / `@morlay/configurable-sandbox`。
层内互引只按设计里那条箭头走（见 [层设计](./.agents/designs/20261113-框架层.md) 第一节）。

**② 不改变 cordis 的运行时语义。** 本层是 cordis 的 DSL 与装配内核（令牌表、装配清单、预检、
静态检查）；容器生命周期、fiber、`effect`、waterfall 的语义归上游 `@deepseek-ai/cordis`。
这里能加的是**表达方式**，不是运行时。

**③ 不 fork 上游 client 包。** 要改行为就用适配行接管；上游一变只改适配行。

**④ 投影契约：上游的一条不缺、一条不多。** 本层有些契约是上游服务的投影（`Slots` ↔ `SlotRegistry`、
`WebServer` ↔ 上游 `webServer`…）。两个方向都是硬约束，且**理由不对称**：

- **上游有的成员必须存在，哪怕我们自己从不调用它**（可以有不一样的实现，但 API 面必须在）。
  理由不是「我们要用它」，是**上游包一旦装进我们的体系就可能调它**——我们不调 ≠ 上游包不调。
  缺一个的后果不是编译错，是那条上游行在运行期读到 `undefined`（`ui-session` 调
  `bindStoreScope` 就是这一类：它上游有、我们只有 `private`，A 形态靠 JS 擦除私有性侥幸活到今天）。
- **我们额外要的能力必须另立独立 `@Injectable` 契约，由适配层桥接 —— 不许往投影契约上加方法。**
  理由：投影契约与上游同名，dsh 形态下 `inject` 拿到的是**上游实例**，我们多出来的成员在那里就是
  `undefined`，而类型上看不出来（`registerDynamic is not a function` 就是这么进的真机）。

判据（可执行）：每个投影契约配一条双向守卫，两个方向都要 `true`：

```ts
export type SlotsCovered = AssertTrue<AssertCoveredStrict<SlotRegistry, Slots>>;  // 上游有、我们缺
export type SlotsNoExtra = AssertTrue<AssertCoveredStrict<Slots, SlotRegistry>>;  // 我们多、上游没有
```

多出来的成员不是「删掉就完」：它们是**真实需求**，正确去处是另立契约（`SlotScopes` / `SlotLedger`
这类）并由装扩展/装配的那一侧提供实现，见 [扩展必须能在两套装配里跑](./zephyr-app/.agents/designs/20261126-扩展必须能在两套装配里跑.md)。

## 判据（可执行的那部分）

**① 依赖方向**：本层不 import 任何上层包。

```sh
rg -n 'from "@morlay/' packages/zephyr -g '*.ts' | grep -v '@morlay/zephyr'
# 必须零命中
```

**② 部署值不进机制**：数据根 / 端口 / 模型 / 凭证这类部署值由装配层给，本层不从环境变量兜底。
框架自己的**诊断开关**用 `ZEPHYR_` 前缀（`ZEPHYR_DEBUG_*` / `ZEPHYR_LOG_*`）。

```sh
rg -n 'process\.env' packages/zephyr/zephyr/src packages/zephyr/zephyr-app/src -g '*.ts'
# 逐个核：带 ZEPHYR_ 前缀的是诊断开关；其余必须能指出它是「与上游同形」的启动参数（附出处）
```

**③ 术语定义权**：本层定义的词（令牌、行、适配行、装配清单、运行模式……）只在
[`packages/zephyr/zephyr/.agents/GLOSSARY.md`](./zephyr/.agents/GLOSSARY.md) 定义，
别处引用不重定义。定义权地图见 [`.agents/GLOSSARY-MAP.md`](../../.agents/GLOSSARY-MAP.md)。

**④ 上游包唯一化的豁免是给本层的**：同一个上游包允许被本层多个包共用（`just audit` 的上游包
唯一化判据对本层豁免）。**别为了让判据变绿去合并本层的包。**

**⑤ 层回归**：

```sh
pnpm exec vitest run packages/zephyr packages/zephyr-desktop
just lint
```

## 记录

层记录在 [`./.agents/`](./.agents/)，包级记录在各包的 `.agents/`。
改这一层之前**先读** [`designs/20261113-框架层.md`](./.agents/designs/20261113-框架层.md)：
它写了七块各自拥有什么、不拥有什么、依赖箭头朝哪边 —— 那是这一层的边界原文。
记录格式与 home 规则见[仓库根规则](../../AGENTS.md)，这里不重复。
