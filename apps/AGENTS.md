# apps/ —— 装配层

> 判断一个东西属不属于这层，只问一句：**它是「本部署装什么、装在哪、值给多少」，还是「怎么装」？**
> 前者 → 这里。后者 → 框架层（`packages/zephyr/` 的启动器与装配内核）。

本层只有三样东西：**工作区配置、两份装配清单（宿主半 + 浏览器半）、部署值。** 生命周期（装配、重载、端口、退出码）与装配机制归启动器；
行的形状与默认值归各域包。`zephyr-custom` 从源码装配；`dsh` 是容器部署壳（装发布线上的包验发布线）。

## 三条红线

**① 只交清单，不管生命周期。** 宿主入口只导出 `providers`：不 `bootstrapApplication`、不 `listen`、不 `mount`；
浏览器侧只许在入口调一次 `bootstrapClient`。同一份清单要被 dev / build / preview / desktop 四种形态复用。

**② 清单是值不是逻辑。** 没有业务分支（`if` / `switch`）、没有自造服务（`class` / `@Injectable`）、没有「按情况改清单」的函数；
差异只经 `configure(实现类, patch)`、`without(...)`、`feature` 表达。改一行的位置就在改别人的激活顺序 —— 改动先说清「哪个清单、哪一段、为什么」。

**③ 部署值只有一处。** 数据根 / 工作区根 / 权限档位 / 模型来源由本层给；进程环境读点在本层唯一，包内不读环境、不猜数据根、不做第二处路径拼接。

## 判据（可执行的那部分）

**① 不接过生命周期**：

```sh
rg -n 'bootstrapApplication\(' apps -g '*.ts'     # 必须零命中（宿主侧只交清单）
rg -n 'bootstrapClient\(' apps -g '*.ts'          # 恰好 1 处：zephyr-custom/src/client/app-boot.ts
```

**② 无业务分支、无自造服务**：

```sh
rg -n '\bif \(|\bswitch \(' apps/zephyr-custom/src -g '*.ts' | grep -v __tests__   # 必须零命中
rg -n '^class |@Injectable|implements ' apps -g '*.ts' | grep -v __tests__         # 必须零命中
```

**③ 部署值的环境读点唯一**：

```sh
rg -n 'process\.env' apps -g '*.ts'
# 恰好 1 处：zephyr-custom/src/zephyr.provide.ts 的 DSH_PERMISSION_MODE（权限档位）；第 2 处 = 两个 home
```

**④ 清单：不撞名 + 两份都真的装得起来**：`pnpm exec vitest run apps/zephyr-custom`
（`vitest list --filesOnly apps/zephyr-custom` 恰好 3 个；少一个 = 那一半又没人装过）

- `assembly-duplicates.spec.ts`：只算名字（`provide` 严格：同名再注册直接抛），不 boot；
- `client/__tests__/client-boot.spec.dom.ts` 与 `__tests__/host-boot.spec.ts`：`appClientProviders()` /
  `customProvidersOf()` 各 boot 两次 —— rows 全 started、能干净卸载（第二次能成 = 第一次真撤销了），
  宿主半用端口 `0` 与本次 tmpdir（`sandbox.toml` 落在 `dataDir` 下），卸载后端口真的关；
- 只判「装得起来 / onInit 全跑完 / 能干净卸载」，不判渲染与行为；**有牙的反证**：把 `bootstrap.ts` 的
  `requiredTokensOf` 归一改回占位 token，两条立刻红在「`sidebarRightTabs` 未初始化：装配顺序错误」。

**⑤ 能构建 + 风格**：`just custom build`（静态面 + 运行时闭包 + 入口产物）+ `just lint`。

清单顺序、依赖方在前、跨段理由有注释 —— 靠评审：逐段读，每段能说出「装的是谁的行、为什么排在这里」。

## 记录

层记录在 [`zephyr-custom/.agents/designs/`](./zephyr-custom/.agents/designs/)：[装配层的边界原文](./zephyr-custom/.agents/designs/20261113-装配层.md)
（也是「部署值 / 宿主装配面 / 补洞行」的定义处）与 [整装测试的分层与生命周期](./zephyr-custom/.agents/designs/20261113-整装测试的分层与生命周期.md)（判据落在哪一层）。
门面与用法：[`zephyr-custom/README.md`](./zephyr-custom/README.md) · [`dsh/README.md`](./dsh/README.md)。记录格式与 home 见[仓库根规则](../AGENTS.md)。
