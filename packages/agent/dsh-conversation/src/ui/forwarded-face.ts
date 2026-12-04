// 「按属性转发」的面 → 上游生成的那一型面：**唯一**的收窄点。
//
// 为什么需要它：上游 `remote.session` / `remote.subagents` 由 typert 从宿主声明生成（几十个成员，
// 一半是流），我们这边只有两张真面——契约服务（`SessionEndpointClient`）与 `Remote` 上挂着的
// namespace。所以这一层用代理：`get` / `has` 两个陷阱把每一次属性读交给那两张面，target 是一张
// 空白面、**永不被读**。
//
// 收窄发生在这一处，并且先问一句「这一面真的接上了吗」：代理必须答得出那个锚成员（用 `in`，
// 走的是它自己的 `has` 陷阱——即「真实的那张面认不认得这个名字」）。答不出就是装配顺序错了，
// 调用点当场抛；交出一张读什么都 `undefined` 的面，报错点会漂到渲染期。

/**
 * 判一个转发面答不答得出锚成员。
 * @param proxy - 按属性转发的代理。
 * @param anchor - 这一面里**一定**有的成员名（契约服务或 namespace 提供）。
 * @returns 是不是这一型面（只收窄，不做别的转换）。
 */
export function isForwardedFace<T extends object>(proxy: object, anchor: string): proxy is T {
  return anchor in proxy;
}
