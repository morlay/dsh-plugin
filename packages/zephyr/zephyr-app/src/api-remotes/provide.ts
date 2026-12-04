// remote 组装载入口的装配清单（一行）。
//
// 装不装由**装配方**的清单决定（与 `provideApiGateway` / `provideClientRemote` 同一条口径）：
// 需要「一个 `@RemoteGroup` 声明就够」的装配把这一行加进清单即可，两端通用（见 `RemoteGroupsDefault`）。
import { provide } from "@morlay/zephyr";
import { RemoteGroupsDefault } from "./remote-groups.service.ts";

/** remote 组的装载入口（宿主半注册执行面，客户端半挂 API 面，有什么做什么）。 */
export const provideRemoteGroups = provide([RemoteGroupsDefault]);
