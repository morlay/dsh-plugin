// 远端访问决策契约（上游 `RemoteAccessService` 的服务面）。
import { Injectable } from "@morlay/zephyr";
import type { AssertCoveredStrict, AssertTrue } from "@morlay/zephyr-app";
import type RemoteAccessService from "@deepseek-ai/dsh-api-remote-access";

// **不占上游名 `remoteAccess`**：派生名是 `zephyr-remote-access`。
//
// 上游 `api/remote-access/src/index.ts:135` 自己 `super(ctx, 'remoteAccess')`；而本仓有大量「上游行 + 我们的行
// 同 ctx 装配」的测试（`publishingTo(RemoteAccess, "remoteAccess")` 就是这么给依赖的），我们再发布一次
// 同一个名字会直接抛 `service "remoteAccess" has been registered`。
// 上游行要这一面时**显式交 deps**（照 `dsh-conversation` 的 `publishingTo` 写法），与 `WebServer` / 宿主面
// `Connection` 同一口径：不假扮上游名字，要就显式给。
@Injectable()
export abstract class RemoteAccess {
  abstract readonly decide: RemoteAccessService["decide"];

  /** 追加一条准入策略（上游 `registerPolicy`）。 */
  abstract readonly registerPolicy: Upstream["registerPolicy"];

  /** 某个主体此刻的准入快照（上游 `snapshotFor`）。 */
  abstract readonly snapshotFor: Upstream["snapshotFor"];

  /** 订阅准入变化（上游 `follow`）。 */
  abstract readonly follow: Upstream["follow"];

  /** 让某份缓存失效（上游 `invalidate`）。 */
  abstract readonly invalidate: Upstream["invalidate"];

  /** 某次调用的准入判定（上游 `allows`）：`@Remote` 方法在分派前都过它。 */
  abstract readonly allows: Upstream["allows"];

  /** 上游 remote 绑定（`bindTypertRemote` 的产物）：登记与查询都经它。 */
  abstract readonly typertRemote: Upstream["typertRemote"];
}

// 上游其余成员（本仓的准入面比上游窄，但契约必须列全：少一条，上游用到时读到 undefined）。
// 形状一律取上游实现类的同名成员，避免手抄签名走样。

/** 上游实现类的实例形状（契约成员的类型都从它取）。 */
type Upstream = InstanceType<typeof RemoteAccessService>;

/**
 * 覆盖守卫（严格）：上游 `InstanceType<typeof RemoteAccessService>` 的每个成员都要有同名、同签名的对应项。
 *
 * 为什么不是 `implements`：上游那份是 cordis `Service` **类**（带私有成员），`implements` 会报
 * TS2720（"Did you mean to extend … and inherit its members as a subclass?"）。签名守卫在这里等价：
 * 漏成员或签名对不上，编译期都会报出成员名（诊断的第二行）。
 */
export type RemoteAccessCovered = AssertTrue<
  AssertCoveredStrict<InstanceType<typeof RemoteAccessService>, RemoteAccess>
>;
