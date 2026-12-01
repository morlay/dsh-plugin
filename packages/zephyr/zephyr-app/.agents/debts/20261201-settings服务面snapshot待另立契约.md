# settings 服务面：`snapshot` 待另立契约（`configure.owner` 宽一档长期豁免）

状态：**部分销账** —— 上游 `SettingsForms` 的 8 个成员已全部补齐、双向守卫已加；剩下两处偏差在守卫里显式豁免（见下）。
范围：`packages/zephyr/zephyr-app/src/setting.contract.ts` 的 `Setting`（`@Injectable({ name: "settings" })`）与其实现 `dsh-setting` 的 `SettingDefault`。
非目标：上游 `documentPath` 的**语义**对齐（上游是 cordis profile patch 的路径，我们是 `<dataDir>/settings.toml`；成员在、语义是本装配的）。
关联：[设置视图的装配层与脱敏](../../../../../packages/agent/.agents/designs/20261122-设置视图带装配层与密钥脱敏.md) · [层能力清单](../designs/20261124-层能力清单.md)

## 事实

上游 `SettingsForms` 的 8 个成员：`configure` / `writable` / `documentPath` / `prepareDocument` / `describe` /
`update` / `replace` / `mutate`。契约现在**全部有**，且签名能放进上游那个位置（`update` / `replace` / `mutate` 回
`Promise<void>`，与上游一致；视图统一从 `describe()` 读，不靠写返回值）。

守卫（编译期判据，`just lint` 跑）在契约文件尾：

- `SettingCovered`（上游有、我们缺）：`AssertCoveredStrict<SettingsForms, SettingFace>`；
- `SettingNoExtra`（我们多、上游没有）：`AssertCoveredStrict<Omit<SettingFace, "configure">, SettingsForms>`。

**有牙的反证**（两条都实测过）：把 `mutate` 从契约删掉 → `Type '"mutate"' does not satisfy the constraint 'true'`；
把反向守卫放回未豁免形态 → `Type '"snapshot"' does not satisfy the constraint 'true'`。诊断直接点名成员，不是「某处有错」。

## 两处仍有的偏差（守卫里显式处理，别默默放宽）

1. **`snapshot`**：我们多出来的整份文档读口（`settings/describe` 端点、`@Setting` 装饰器、`dsh-permission` 在用）。
   上游没有它——上游的等价物是 `describe()` 的 `user` 字段，而那一份**已脱敏**，落盘要的是明文，所以拿不到。
   按框架层红线④，多出来的能力该另立独立 `@Injectable` 契约、由适配层桥接；现在的做法是 `SettingFace = Omit<Setting, "snapshot">`。
2. **`configure.owner`**：我们按 `object` 收（上游传 `ctx.fiber`）。参数宽一档是有意的——本层不持有 cordis 的 `Fiber` 类型面。
   反向守卫用 `Omit<SettingFace, "configure">` 放它过去。

## 已经发生的事故（这条债的成因）

上游 timeline 在 `uiLanguage` getter 里读 `ctx.get("settings")?.describe({ redactSecrets: true })`
（`vendor/deepseek-harness/packages/experimental/timeline/src/index.ts:39`）；这套装配此前**没有** `describe`，
于是每轮运行算语言时抛 `TypeError: describe is not a function`，整个 turn 直接失败。守卫正是在这次补的。

## 钉住这条路的用例

- `packages/agent/dsh-setting/src/__tests__/setting.spec.ts`「`ctx.get('settings')?.describe(...)` 读得到 locale 的 `value`」：
  按上游的读法读服务面；
- `packages/agent/dsh-setting/src/__tests__/setting.spec.ts`「`describe` 与 `snapshot` 读得到同一份写」：两个读口不漂；
- `packages/agent/dsh-timeline/src/__tests__/timeline.spec.ts`「上游按名字读设置面那条路走得通」：**装配起来之后**，
  一棵含 timeline 的最小树里读一次 `ctx.get("settings")?.describe(...)`（离故障最近的回归钉）。

## 销账条件

Done when 任一成立：

- **`snapshot` 另立契约**：新建独立 `@Injectable`（派生名，不进投影契约），由适配层桥接给 `SettingDefault` 的同一份内存文档；
  消费方（端点 / 装饰器 / `dsh-permission`）改注入它，然后 `type SettingFace = Setting`（去掉 Omit）仍绿。
- **`snapshot` 失去消费者**：删它，消费方改走 `describe()`（这时要先回答「secret 明文从哪来」）。
- **`configure.owner`**：要么收窄到上游 `Fiber`（引入 cordis 的类型面）并去掉那条 `Omit`，要么把「宽一档」写进本文件作为**长期**决定。
