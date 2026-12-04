// `server.address()` 的两条用例都读端口：判据收在这里，别在调用点断言。
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { isObjectLike } from "../../client/shape.ts";

/**
 * 值的形状判据：`server.address()` 给的是 TCP 地址（不是 unix socket 的字符串）。
 * @param value - 读到的地址。
 * @returns 能不能按 `AddressInfo` 读。
 */
export function isAddressInfo(value: unknown): value is AddressInfo {
  return isObjectLike(value) && "port" in value && "address" in value;
}

/**
 * 拿一个服务实际监听的地址。
 * @param server - 已 listen 的服务。
 * @returns TCP 地址。
 * @throws 服务没 listen（或监听在 unix socket 上）。
 */
export function addressOf(server: Server): AddressInfo {
  const address = server.address();
  if (!isAddressInfo(address)) throw new Error("[spec] 服务没有 TCP 地址（没 listen？）");
  return address;
}