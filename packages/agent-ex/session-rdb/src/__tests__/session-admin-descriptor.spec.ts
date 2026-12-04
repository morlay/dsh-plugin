// 判据：`sessionAdmin` 是**自研组**（没有上游对标面），所以不能套 `AssertWireFace<上游, 契约>`。
// 它需要的是另一档：**契约声明的方法集 == `loadTypertRemote()` 编出来的 descriptor 集合**。
//
// 这一档抓的是「契约加了方法、descriptor 没跟上」——那是自研组最现实的漂移：两种来源（方法的 `@RemoteMethod`
// 与 `remoteDescriptorsOf` 的编译）都读同一份元数据，但**读法不同**（一个收名字、一个编参数表），
// 任何一边少一条都该在装配前就被抓住，而不是等浏览器调到一个不存在的端点。
//
// **别为自研组编一个假上游面**：`zephyr-app/src/contract-coverage.ts` 的头注明令禁止「只核键的弱变体」——
// 那种守卫看起来在守、其实守不住。这里用运行期判据，因为它判的是**编译产物**。
import { describe, expect, test } from "@morlay/zephyr/testing";
import { remoteGroupOptionsOf, remoteMethodsOf } from "@morlay/zephyr-app/remote";
import { isRecord } from "../data/record.ts";
import { SessionAdminEndpoint } from "../endpoint/session-admin.endpoint.ts";

/**
 * 一条 descriptor 的 `id`（`<组>/<方法>`）；读不到形状时给一句可读的说明，不混成 `undefined`。
 * @param entry - `descriptors` 的一项（框架不解释内容，元素是 `unknown`）。
 * @returns `id` 字段，或说明它不是对象。
 */
function descriptorIdOf(entry: unknown): unknown {
  return isRecord(entry) ? entry["id"] : "(不是对象)";
}

describe("sessionAdmin 组：descriptor 覆盖契约声明的全部方法", () => {
  test("契约的惰性绑定覆盖它声明的全部方法（运行期：真调 remoteDescriptorsOf 比对 id 集合）", async () => {
    // **只判运行行为**：读一次惰性绑定、把它编出来的 descriptor id 与契约方法集逐条比。
    // 「绑定必须写在契约上、不在实现类上」是**源码结构**判据，已搬到 `just audit` 的
    // 「绑定只在 src/endpoint/ 的契约上声明」（扫全仓、用 AST）。
    const load = lazyBindingOf(SessionAdminEndpoint);
    if (load === undefined) throw new Error("契约必须给出惰性绑定");
    const binding: unknown = await load();
    const descriptors: unknown = isRecord(binding) ? binding["descriptors"] : undefined;
    // **双向相等**：少一条是「契约有、descriptor 没有」（端点 404），多一条是「descriptor 有、契约没有」
    //（编出来一个没人声明的方法面）。`toEqual` 两个方向都抓。
    expect(
      (Array.isArray(descriptors) ? descriptors : []).map((entry) => descriptorIdOf(entry)),
    ).toEqual(remoteMethodsOf(SessionAdminEndpoint).map((method) => `sessionAdmin/${method}`));
  });
});
/**
 * 一个类上 @RemoteGroup 的**惰性绑定**（`remoteGroupOptionsOf` 已沿原型链取）。
 *
 * 字段名只有 {@link RemoteGroupOptions.loadTypertRemote} 一个：改名前后都认会让判据在过渡期静默失效。
 * @param cls - 契约类或实现类。
 * @returns 惰性通道；没声明就是 `undefined`。
 */
function lazyBindingOf(cls: unknown): (() => Promise<unknown>) | undefined {
  return remoteGroupOptionsOf(cls)?.loadTypertRemote;
}
