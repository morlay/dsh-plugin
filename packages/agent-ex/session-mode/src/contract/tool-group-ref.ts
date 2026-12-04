// 名单里引用整组时的写法：MCP 组直接用 `mcp:<server>`，其余加 `group:` 前缀。
//
// 纯字符串处理、两端共用（宿主半用它收口名单，浏览器半用它渲染面板的组引用），所以放契约面：
// 浏览器半够 `../contract/**` 就够，不必去够端点面（面入口纪律，见 `devkit` 的 `rules.ts` 判据 A2）。
export function groupRef(group: string): string {
  return group.startsWith("mcp:") ? group : `group:${group}`;
}

export function refGroup(ref: string): string {
  return ref.startsWith("group:") ? ref.slice("group:".length) : ref;
}
